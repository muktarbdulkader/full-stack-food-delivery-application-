import { Response, NextFunction } from 'express';
import { Order, IOrder } from '../models/Order.model';
import { Food } from '../models/Food.model';
import { RestaurantTable } from '../models/RestaurantTable.model';
import { Branch } from '../models/Branch.model';
import { TableSession } from '../models/TableSession.model';
import { CashRegister } from '../models/CashRegister.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import {
  emitOrderToKitchen,
  emitPaymentReceived,
  emitTableStatusUpdate,
} from '../services/socket.service';
import { generateSecureQRToken, generateTableQRCodeDataUrl } from '../services/qr.service';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';
import { runWithTransaction } from '../utils/dbTransaction';

const generateOrderNumber = (): string => {
  const prefix = 'POS';
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
};

const CASHIER_ROLES = [
  'cashier',
  'branch_manager',
  'restaurant_admin',
  'business_owner',
  'admin',
  'super_admin',
];

const hasRefundAuthorization = (user: any): boolean => {
  if (!user) return false;
  if (
    ['super_admin', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin'].includes(
      user.role
    )
  ) {
    return true;
  }
  const perms: string[] = user.permissions || [];
  return (
    perms.includes('payments.refund') ||
    perms.includes('pos.refund') ||
    perms.includes('all')
  );
};

// ─── CREATE POS Sale / Waiter Dine-in Table Order ──────────────────────────────
// POST /api/pos/sale
export const createPosSale = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const {
      items,
      orderType = 'dine_in',
      tableNumber,
      tableId,
      customerId,
      customerPhone,
      discount = 0,
      paymentMethod = 'cash',
      collectPaymentNow = false,
      deliveryAddress,
      notes,
      priority = 'normal',
    } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      throw createError('At least one item is required', 400);
    }

    const tenant = getTenantFilter(req, true);
    const resolvedOrgId = tenant.organizationId?.toString();
    let resolvedBranchId = tenant.branchId?.toString();

    if (!resolvedOrgId) {
      throw createError('Organization context required', 403);
    }

    // Resolve foods and verify tenant ownership
    let subtotal = 0;
    const resolvedItems: IOrder['items'] = [];

    for (const item of items) {
      const food = await Food.findById(item.foodId).lean();
      if (!food) throw createError(`Food not found: ${item.foodId}`, 404);
      if (!food.isAvailable) throw createError(`${food.name} is not available`, 400);
      if (
        food.organizationId &&
        req.user?.role !== 'super_admin' &&
        food.organizationId.toString() !== resolvedOrgId
      ) {
        throw createError(`Access denied: menu item '${food.name}' belongs to another restaurant`, 403);
      }

      const qty = Math.max(1, Number(item.quantity) || 1);
      let unitPrice = food.price;
      if (item.selectedPortion && food.portions) {
        const portion = food.portions.find((p: any) => p.name === item.selectedPortion);
        if (portion) unitPrice = portion.price;
      }

      let extrasTotal = 0;
      const resolvedExtras: { name: string; price: number }[] = [];
      if (item.selectedExtras && Array.isArray(item.selectedExtras)) {
        for (const extra of item.selectedExtras) {
          if (food.extras) {
            const dbExtra = food.extras.find((e: any) => e.name === extra.name);
            if (dbExtra) {
              resolvedExtras.push({ name: dbExtra.name, price: dbExtra.price });
              extrasTotal += dbExtra.price;
            }
          }
        }
      }

      subtotal += (unitPrice + extrasTotal) * qty;

      resolvedItems.push({
        food: food._id as any,
        quantity: qty,
        price: unitPrice + extrasTotal,
        selectedPortion: item.selectedPortion,
        selectedExtras: resolvedExtras,
        instructions: item.instructions || '',
        station: food.kitchenStation || 'Main Kitchen',
        isKitchenReady: false,
        prepStatus: 'pending',
        servingStatus: 'pending',
      });
    }

    const TAX_RATE = 0.15;
    const tax = parseFloat((subtotal * TAX_RATE).toFixed(2));
    const discountAmount = Math.min(Number(discount) || 0, subtotal);
    const totalAmount = parseFloat((subtotal + tax - discountAmount).toFixed(2));

    // Strictly tenant-scoped branch fallback if not specified
    if (!resolvedBranchId) {
      const orgBranch = await Branch.findOne({ organizationId: resolvedOrgId, isActive: true }).sort({
        isMainBranch: -1,
      });
      resolvedBranchId = orgBranch?._id?.toString();
    }

    // Tenant-scoped table & TableSession resolution
    let resolvedTableId: string | undefined;
    let resolvedTableNumber: string | undefined;
    let resolvedSessionId: string | undefined;

    if (orderType === 'dine_in') {
      let table: any = null;

      if (tableId) {
        table = await RestaurantTable.findOne({
          _id: tableId,
          organizationId: resolvedOrgId,
          isActive: true,
        });
      }

      if (!table && tableNumber) {
        const raw = String(tableNumber).trim();
        const unpadded = raw.replace(/^0+/, '') || raw;
        const padded = raw.padStart(2, '0');
        const stripped = raw.replace(/^(table|t-?)\s*/i, '').trim();
        const strippedPadded = stripped ? stripped.padStart(2, '0') : raw;
        const candidates = Array.from(
          new Set([raw, unpadded, padded, stripped, strippedPadded])
        ).filter(Boolean);

        if (resolvedBranchId) {
          table = await RestaurantTable.findOne({
            organizationId: resolvedOrgId,
            branchId: resolvedBranchId,
            tableNumber: { $in: candidates },
            isActive: true,
          });
        }

        if (!table) {
          table = await RestaurantTable.findOne({
            organizationId: resolvedOrgId,
            tableNumber: { $in: candidates },
            isActive: true,
          });
        }
      }

      // Safe tenant-scoped table auto-creation ONLY within caller's own org & branch
      if (!table && tableNumber && resolvedBranchId) {
        const rawNum = String(tableNumber).trim();
        const qrToken = generateSecureQRToken();
        const qrCodeUrl = await generateTableQRCodeDataUrl(qrToken);

        table = await RestaurantTable.create({
          organizationId: resolvedOrgId,
          branchId: resolvedBranchId,
          tableNumber: rawNum,
          name: `Table ${rawNum}`,
          diningArea: 'Main Dining',
          capacity: 4,
          status: 'occupied',
          qrToken,
          qrCodeUrl,
          isActive: true,
        });
      }

      if (!table) {
        throw createError('Valid dining table not found in your branch', 404);
      }

      resolvedTableId = table._id.toString();
      resolvedTableNumber = table.tableNumber;
      resolvedBranchId = table.branchId.toString();

      let session = await TableSession.findOne({
        tableId: table._id,
        organizationId: resolvedOrgId,
        status: { $in: ['active', 'billing'] },
      });

      if (!session) {
        session = await TableSession.create({
          organizationId: table.organizationId,
          branchId: table.branchId,
          tableId: table._id,
          tableNumber: table.tableNumber,
          guestCount: 2,
          status: 'active',
          openedAt: new Date(),
          openedBy: req.user?._id,
          orders: [],
          subtotal: 0,
          tax: 0,
          serviceCharge: 0,
          discount: 0,
          totalAmount: 0,
          paidAmount: 0,
          balanceDue: 0,
          paymentStatus: 'unpaid',
        });
        table.currentSessionId = session._id;
      }

      table.status = 'waiting_for_food';
      await table.save();
      resolvedSessionId = session._id.toString();
    }

    // CRITICAL PAYMENT SEPARATION RULE:
    // Creating an order is NOT receiving payment.
    // Waiters NEVER settle orders on creation; only an authorized cashier explicitly passing collectPaymentNow=true on counter takeaway can settle immediately.
    const canCollectImmediate =
      collectPaymentNow === true &&
      orderType === 'takeaway' &&
      CASHIER_ROLES.includes(req.user?.role || '') &&
      req.user?.role !== 'waiter';

    const order = await Order.create({
      orderNumber: generateOrderNumber(),
      orderType: orderType || 'dine_in',
      organizationId: resolvedOrgId,
      branchId: resolvedBranchId,
      user: customerId,
      createdByStaff: req.user?._id,
      tableId: resolvedTableId,
      tableNumber: resolvedTableNumber,
      tableSessionId: resolvedSessionId,
      items: resolvedItems,
      subtotal,
      tax,
      discount: discountAmount,
      totalAmount,
      status: 'confirmed',
      kitchenStatus: 'pending',
      servingStatus: 'pending',
      deliveryStatus: orderType === 'delivery' ? 'pending_assignment' : 'none',
      priority,
      payment: {
        method: paymentMethod,
        status: canCollectImmediate ? 'paid' : 'unpaid',
        paidAmount: canCollectImmediate ? totalAmount : 0,
        balanceDue: canCollectImmediate ? 0 : totalAmount,
        paidAt: canCollectImmediate ? new Date() : undefined,
        confirmedBy: canCollectImmediate ? req.user?._id : undefined,
        payments: canCollectImmediate
          ? [
              {
                amount: totalAmount,
                method: paymentMethod,
                paidAt: new Date(),
                collectedBy: req.user?._id,
                status: 'paid',
              },
            ]
          : [],
      },
      phone: customerPhone || '',
      notes: notes || `Order for Table ${resolvedTableNumber || 'Counter'}`,
      deliveryAddress: deliveryAddress || '',
      statusHistory: [{ status: 'confirmed', timestamp: new Date() }],
    });

    if (resolvedSessionId) {
      const session = await TableSession.findById(resolvedSessionId);
      if (session) {
        session.orders.push(order._id);
        session.subtotal = parseFloat((session.subtotal + subtotal).toFixed(2));
        session.tax = parseFloat((session.tax + tax).toFixed(2));
        session.discount = parseFloat((session.discount + discountAmount).toFixed(2));
        session.totalAmount = parseFloat((session.totalAmount + totalAmount).toFixed(2));
        session.balanceDue = parseFloat(
          (session.totalAmount - (session.paidAmount || 0)).toFixed(2)
        );
        session.paymentStatus =
          session.paidAmount <= 0
            ? 'unpaid'
            : session.balanceDue > 0.01
            ? 'partially_paid'
            : 'paid';
        await session.save();
      }
    }

    if (resolvedBranchId) {
      emitOrderToKitchen(resolvedBranchId, {
        orderId: order._id,
        orderNumber: order.orderNumber,
        orderType: order.orderType,
        tableNumber: resolvedTableNumber,
        items: resolvedItems,
        notes: order.notes,
        createdAt: order.createdAt,
      });
      if (resolvedTableId) {
        emitTableStatusUpdate(resolvedBranchId, resolvedTableId, 'waiting_for_food', resolvedOrgId);
      }
    }

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: resolvedOrgId as any,
      branchId: resolvedBranchId as any,
      action: 'ORDER_CREATED',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: {
        orderNumber: order.orderNumber,
        orderType: order.orderType,
        tableNumber: resolvedTableNumber,
        totalAmount,
        paymentStatus: order.payment.status,
      },
    });

    const populated = await Order.findById(order._id)
      .populate('items.food', 'name image price category')
      .lean();

    res.status(201).json({
      status: 'success',
      message: `Order #${order.orderNumber} sent to kitchen (${order.payment.status})`,
      data: {
        order: populated,
        orderNumber: order.orderNumber,
        tableNumber: resolvedTableNumber,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─── GET Unpaid / Partially Paid Bills for Cashier Desk ──────────────────────
// GET /api/pos/unpaid
export const getUnpaidBills = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const filter: Record<string, any> = {
      ...tenant,
      status: { $ne: 'cancelled' },
      'payment.status': { $in: ['unpaid', 'pending', 'partially_paid'] },
    };

    const [orders, openSessions] = await Promise.all([
      Order.find(filter)
        .populate('items.food', 'name price image')
        .populate('tableId', 'tableNumber name diningArea status')
        .sort({ createdAt: -1 })
        .lean(),
      TableSession.find({
        ...tenant,
        status: { $in: ['active', 'billing'] },
        balanceDue: { $gt: 0 },
      })
        .populate({
          path: 'orders',
          populate: { path: 'items.food', select: 'name price image' },
        })
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    res.status(200).json({
      status: 'success',
      data: { orders, tableSessions: openSessions },
    });
  } catch (error) {
    next(error);
  }
};

// ─── SETTLE Order Payment (Cash, Digital, Partial, Split) ─────────────────────
// POST /api/pos/orders/:id/pay
export const settleOrderPayment = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const {
      method = 'cash',
      amount,
      discount = 0,
      reference,
      transactionReference,
      splits,
    } = req.body;
    const singleRef = reference || transactionReference;

    const updatedOrder = await runWithTransaction(async (dbSession) => {
      const orderQuery = Order.findById(id);
      if (dbSession) orderQuery.session(dbSession);
      const order = await orderQuery;

      if (!order) throw createError('Order not found', 404);
      assertTenantRecord(req, order.organizationId, 'Order');

      if (order.status === 'cancelled' || order.payment.status === 'refunded') {
        throw createError('Cannot collect payment for a cancelled or refunded order', 400);
      }
      if (order.payment.status === 'paid') {
        throw createError('Order is already paid in full', 400);
      }

      // Apply optional authorized cashier discount once before settling
      const extraDiscount = Math.max(0, Number(discount) || 0);
      if (extraDiscount > 0) {
        const maxAllowableDiscount = Math.max(0, order.totalAmount - (order.payment.paidAmount || 0));
        const applied = Math.min(extraDiscount, maxAllowableDiscount);
        order.discount = parseFloat(((order.discount || 0) + applied).toFixed(2));
        order.totalAmount = parseFloat((order.totalAmount - applied).toFixed(2));
      }

      const prevPaid = order.payment.paidAmount || 0;
      const currentRemaining = Math.max(0, parseFloat((order.totalAmount - prevPaid).toFixed(2)));

      // Support single or split payments
      const paymentLines: Array<{
        method: 'cash' | 'card' | 'mpesa' | 'telebirr' | 'cbebirr';
        amount: number;
        reference?: string;
      }> = Array.isArray(splits) && splits.length > 0
        ? splits.map((s: any) => ({
            method: s.method || 'cash',
            amount: Number(s.amount) || 0,
            reference: s.reference || s.transactionReference,
          }))
        : [
            {
              method,
              amount: amount !== undefined ? Number(amount) : currentRemaining,
              reference: singleRef,
            },
          ];

      const totalIncoming = parseFloat(
        paymentLines.reduce((sum, l) => sum + l.amount, 0).toFixed(2)
      );

      if (totalIncoming <= 0) {
        throw createError('Payment amount must be greater than zero', 400);
      }
      if (totalIncoming > currentRemaining + 0.01) {
        throw createError(
          `Payment amount (${totalIncoming}) exceeds remaining balance (${currentRemaining})`,
          400
        );
      }

      // Prevent duplicate reference reuse on digital payments
      for (const line of paymentLines) {
        if (line.reference) {
          const dup = (order.payment.payments || []).some(
            (p) => p.reference === line.reference && p.status === 'paid'
          );
          if (dup) {
            throw createError(`Duplicate payment reference detected: ${line.reference}`, 409);
          }
        }
        order.payment.payments = order.payment.payments || [];
        order.payment.payments.push({
          amount: line.amount,
          method: line.method,
          reference: line.reference,
          transactionId: line.reference || `CSH-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
          paidAt: new Date(),
          collectedBy: req.user?._id,
          status: 'paid',
        });
      }

      const newPaid = parseFloat((prevPaid + totalIncoming).toFixed(2));
      const newRemaining = Math.max(0, parseFloat((order.totalAmount - newPaid).toFixed(2)));

      order.payment.method = paymentLines[0].method;
      order.payment.paidAmount = newPaid;
      order.payment.balanceDue = newRemaining;
      order.payment.confirmedBy = req.user?._id;
      if (newRemaining <= 0.01) {
        order.payment.status = 'paid';
        order.payment.paidAt = new Date();
        order.payment.balanceDue = 0;
      } else {
        order.payment.status = 'partially_paid';
      }

      await order.save({ session: dbSession || undefined });

      // Update active Cash Register totals in DB
      if (req.user?._id) {
        const cashDelta = paymentLines
          .filter((l) => l.method === 'cash')
          .reduce((s, l) => s + l.amount, 0);
        const digitalDelta = paymentLines
          .filter((l) => l.method !== 'cash')
          .reduce((s, l) => s + l.amount, 0);

        const regQuery = CashRegister.findOne({
          cashierId: req.user._id,
          organizationId: order.organizationId,
          status: 'open',
        });
        if (dbSession) regQuery.session(dbSession);
        const register = await regQuery;

        if (register) {
          register.totalCashSales = parseFloat(((register.totalCashSales || 0) + cashDelta).toFixed(2));
          register.totalDigitalSales = parseFloat(
            ((register.totalDigitalSales || 0) + digitalDelta).toFixed(2)
          );
          register.expectedClosingBalance = parseFloat(
            (
              (register.openingBalance || 0) +
              register.totalCashSales -
              (register.totalRefunds || 0)
            ).toFixed(2)
          );
          await register.save({ session: dbSession || undefined });
        }
      }

      // Sync TableSession & Table status if dine-in
      if (order.tableSessionId) {
        const sessQuery = TableSession.findById(order.tableSessionId);
        if (dbSession) sessQuery.session(dbSession);
        const tableSession = await sessQuery;

        if (tableSession) {
          tableSession.paidAmount = parseFloat(
            ((tableSession.paidAmount || 0) + totalIncoming).toFixed(2)
          );
          tableSession.discount = parseFloat(((tableSession.discount || 0) + extraDiscount).toFixed(2));
          tableSession.totalAmount = parseFloat(
            Math.max(0, tableSession.totalAmount - extraDiscount).toFixed(2)
          );
          tableSession.balanceDue = Math.max(
            0,
            parseFloat((tableSession.totalAmount - tableSession.paidAmount).toFixed(2))
          );

          if (tableSession.balanceDue <= 0.01) {
            tableSession.balanceDue = 0;
            tableSession.paymentStatus = 'paid';
            tableSession.status = 'settled';
            tableSession.settlementDetails = {
              method: paymentLines.map((l) => l.method).join('+'),
              settledAt: new Date(),
              settledBy: req.user?._id,
            };

            if (order.tableId) {
              const tQuery = RestaurantTable.findById(order.tableId);
              if (dbSession) tQuery.session(dbSession);
              const table = await tQuery;
              if (table) {
                table.status = 'cleaning';
                await table.save({ session: dbSession || undefined });
                emitTableStatusUpdate(
                  table.branchId.toString(),
                  table._id.toString(),
                  'cleaning',
                  table.organizationId.toString()
                );
              }
            }
          } else {
            tableSession.paymentStatus = 'partially_paid';
          }
          await tableSession.save({ session: dbSession || undefined });
        }
      }

      await AuditLog.create({
        userId: req.user?._id,
        userName: req.user?.name,
        userRole: req.user?.role,
        organizationId: order.organizationId,
        branchId: order.branchId,
        action: 'PAYMENT_COLLECTED',
        entityType: 'Order',
        entityId: order._id.toString(),
        details: {
          amountCollected: totalIncoming,
          paymentStatus: order.payment.status,
          remainingBalance: order.payment.balanceDue,
          methods: paymentLines.map((l) => ({ method: l.method, amount: l.amount })),
        },
      });

      if (order.branchId) {
        emitPaymentReceived(order.branchId.toString(), {
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount: totalIncoming,
          paymentStatus: order.payment.status,
        });
      }

      return order;
    });

    const populated = await Order.findById(updatedOrder._id)
      .populate('items.food', 'name price image')
      .lean();

    res.status(200).json({
      status: 'success',
      message:
        updatedOrder.payment.status === 'paid'
          ? 'Order paid in full'
          : `Partial payment recorded. Remaining balance: ${updatedOrder.payment.balanceDue}`,
      data: { sale: populated, order: populated },
    });
  } catch (error) {
    next(error);
  }
};

// ─── GET POS Sales History ────────────────────────────────────────────────────
export const getPosSales = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderType, date, page = '1', limit = '20' } = req.query;
    const filter: Record<string, any> = {
      ...getTenantFilter(req, true),
    };

    if (orderType) filter.orderType = orderType;
    if (date) {
      const start = new Date(date as string);
      start.setHours(0, 0, 0, 0);
      const end = new Date(date as string);
      end.setHours(23, 59, 59, 999);
      filter.createdAt = { $gte: start, $lte: end };
    }

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate('items.food', 'name image price')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit as string))
        .lean(),
      Order.countDocuments(filter),
    ]);

    res.status(200).json({
      status: 'success',
      data: {
        orders,
        pagination: {
          total,
          page: parseInt(page as string),
          limit: parseInt(limit as string),
          pages: Math.ceil(total / parseInt(limit as string)),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─── GET POS Dashboard Stats ──────────────────────────────────────────────────
export const getPosStats = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { date } = req.query;
    const tenant = getTenantFilter(req, true);
    const filter: Record<string, any> = {
      ...tenant,
      status: { $nin: ['cancelled'] },
      'payment.status': 'paid',
    };

    if (date) {
      const start = new Date(date as string);
      start.setHours(0, 0, 0, 0);
      const end = new Date(date as string);
      end.setHours(23, 59, 59, 999);
      filter.createdAt = { $gte: start, $lte: end };
    }

    const [totalOrders, revenue, byType] = await Promise.all([
      Order.countDocuments(filter),
      Order.aggregate([
        { $match: filter },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.aggregate([
        { $match: filter },
        {
          $group: {
            _id: '$orderType',
            count: { $sum: 1 },
            revenue: { $sum: '$totalAmount' },
          },
        },
      ]),
    ]);

    res.status(200).json({
      status: 'success',
      data: {
        stats: {
          totalOrders,
          totalRevenue: revenue[0]?.total ?? 0,
          byType,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─── PROCESS Refund (Authorization-Checked + Real Refund Entry) ───────────────
export const processRefund = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!hasRefundAuthorization(req.user)) {
      throw createError('Access denied: refund authorization permission required', 403);
    }

    const { reason, amount, providerRefundConfirmed = false } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) throw createError('Order not found', 404);

    assertTenantRecord(req, order.organizationId, 'Order');

    if (order.payment.status === 'refunded') {
      throw createError('Order has already been refunded', 400);
    }
    if (!['paid', 'partially_paid'].includes(order.payment.status)) {
      throw createError('Only paid or partially paid orders can be refunded', 400);
    }

    const refundAmount =
      amount !== undefined
        ? Math.min(Number(amount), order.payment.paidAmount || order.totalAmount)
        : order.payment.paidAmount || order.totalAmount;

    const isExternalDigital = ['mpesa', 'telebirr', 'cbebirr', 'card'].includes(
      order.payment.method
    );

    // Do NOT falsely claim an external provider refund succeeded unless verified
    const providerStatus = isExternalDigital
      ? providerRefundConfirmed
        ? 'provider_confirmed'
        : 'pending_provider_verification'
      : 'cash_returned';

    order.payment.refunds = order.payment.refunds || [];
    order.payment.refunds.push({
      amount: refundAmount,
      reason: reason || 'Authorized refund',
      method: order.payment.method,
      status: isExternalDigital && !providerRefundConfirmed ? 'pending' : 'completed',
      providerStatus,
      refundedBy: req.user?._id,
      refundedAt: new Date(),
      reference: `REF-${Date.now().toString(36).toUpperCase()}`,
    });

    if (!isExternalDigital || providerRefundConfirmed) {
      order.payment.status = 'refunded';
      order.status = 'cancelled';
    }

    order.statusHistory = order.statusHistory ?? [];
    order.statusHistory.push({
      status: order.status,
      timestamp: new Date(),
      note: `Refund (${providerStatus}): ${reason || 'No reason provided'}`,
    });
    await order.save();

    if (order.payment.method === 'cash' && req.user?._id) {
      const register = await CashRegister.findOne({
        cashierId: req.user._id,
        organizationId: order.organizationId,
        status: 'open',
      });
      if (register) {
        register.totalRefunds = parseFloat(((register.totalRefunds || 0) + refundAmount).toFixed(2));
        await register.save();
      }
    }

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'REFUND_PROCESSED',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: {
        refundAmount,
        method: order.payment.method,
        providerStatus,
        reason,
      },
    });

    res.status(200).json({
      status: 'success',
      message:
        isExternalDigital && !providerRefundConfirmed
          ? 'Refund request recorded awaiting payment-provider confirmation'
          : 'Refund processed successfully',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── GET Available Tables for POS ────────────────────────────────────────────
export const getPOSTables = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const filter: Record<string, any> = {
      isActive: true,
      ...getTenantFilter(req, true),
    };

    const tables = await RestaurantTable.find(filter)
      .select('tableNumber name diningArea capacity status currentSessionId')
      .sort({ tableNumber: 1 })
      .lean();

    res.status(200).json({ status: 'success', data: { tables } });
  } catch (error) {
    next(error);
  }
};
