import { Response, NextFunction } from 'express';
import { Order } from '../models/Order.model';
import { Food } from '../models/Food.model';
import { User } from '../models/User.model';
import { Branch } from '../models/Branch.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import { AuthRequest } from '../middlewares/auth.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';
import { sendOrderConfirmation, sendOrderStatusUpdate } from '../utils/email';

export const createOrder = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { items, location, payment, phone, notes, branchId } = req.body;
    const userId = req.user!._id;

    if (!items || items.length === 0) {
      throw createError('Order must have at least one item', 400);
    }

    let totalAmount = 0;
    const orderItems = [];
    let resolvedOrgId: any = undefined;
    let resolvedBranchId: any = branchId;

    for (const item of items) {
      const food = await Food.findById(item.foodId);
      if (!food) throw createError(`Food with id ${item.foodId} not found`, 404);
      if (!food.isAvailable) throw createError(`${food.name} is not available`, 400);

      if (!resolvedOrgId && food.organizationId) {
        resolvedOrgId = food.organizationId;
      }
      if (!resolvedBranchId && food.branchId) {
        resolvedBranchId = food.branchId;
      }

      totalAmount += food.price * item.quantity;
      orderItems.push({
        food: food._id,
        quantity: item.quantity,
        price: food.price,
        station: food.kitchenStation || 'Main Kitchen',
      });
    }

    if (resolvedOrgId && !resolvedBranchId) {
      const mainBranch = await Branch.findOne({ organizationId: resolvedOrgId, isActive: true }).sort({
        isMainBranch: -1,
      });
      resolvedBranchId = mainBranch?._id;
    }

    const deliveryAddress = location
      ? `${location.address}, ${location.city}, ${location.zipCode || ''}`
      : '';
    const estimatedDelivery = new Date(Date.now() + 45 * 60 * 1000);

    const order = await Order.create({
      orderNumber: `DEL-${Date.now().toString(36).toUpperCase()}`,
      orderType: 'delivery',
      organizationId: resolvedOrgId,
      branchId: resolvedBranchId,
      user: userId,
      items: orderItems,
      subtotal: totalAmount,
      totalAmount,
      deliveryAddress,
      location,
      payment: {
        method: payment?.method || 'cash',
        status: 'pending',
      },
      phone,
      notes,
      estimatedDelivery,
    });

    const populatedOrder = await Order.findById(order._id)
      .populate('items.food', 'name price image')
      .populate('user', 'name email');

    const user = await User.findById(userId);
    if (user?.email) {
      sendOrderConfirmation(user.email, order._id.toString(), totalAmount);
    }

    res.status(201).json({ status: 'success', data: { order: populatedOrder } });
  } catch (error) {
    next(error);
  }
};

export const getMyOrders = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const orders = await Order.find({ user: req.user!._id })
      .populate('items.food', 'name price image')
      .sort({ createdAt: -1 });

    res.status(200).json({ status: 'success', results: orders.length, data: { orders } });
  } catch (error) {
    next(error);
  }
};

export const getOrderById = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('items.food', 'name price image')
      .populate('user', 'name email');

    if (!order) throw createError('Order not found', 404);

    const isOwner = order.user && (order.user as any)._id?.toString() === req.user!._id.toString();
    const isStaffSameOrg =
      req.user!.role !== 'user' &&
      req.user!.role !== 'guest' &&
      (req.user!.role === 'super_admin' ||
        (req.user!.organizationId &&
          order.organizationId?.toString() === req.user!.organizationId.toString()));

    if (!isOwner && !isStaffSameOrg) {
      throw createError('Not authorized', 403);
    }

    res.status(200).json({ status: 'success', data: { order } });
  } catch (error) {
    next(error);
  }
};

export const getAllOrders = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { status } = req.query;
    const filter: Record<string, unknown> = {
      ...getTenantFilter(req, false),
    };
    if (status) filter.status = status;

    const orders = await Order.find(filter)
      .populate('items.food', 'name price image')
      .populate('user', 'name email phone')
      .sort({ createdAt: -1 });

    res.status(200).json({ status: 'success', results: orders.length, data: { orders } });
  } catch (error) {
    next(error);
  }
};

export const updateOrderStatus = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { status } = req.body;
    const validStatuses = [
      'pending',
      'confirmed',
      'preparing',
      'ready',
      'served',
      'out_for_delivery',
      'delivered',
      'cancelled',
    ];

    if (!validStatuses.includes(status)) throw createError('Invalid status', 400);

    const order = await Order.findById(req.params.id).populate('user', 'email');
    if (!order) throw createError('Order not found', 404);

    assertTenantRecord(req, order.organizationId, 'Order');

    const previousStatus = order.status;
    order.status = status;

    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push({
      status,
      timestamp: new Date(),
      note: `Status changed from ${previousStatus} to ${status}`,
    });

    if (status === 'delivered') {
      if (order.tracking) {
        order.tracking.deliveredAt = new Date();
      }
    }

    if (status === 'confirmed' && !order.estimatedDelivery) {
      order.estimatedDelivery = new Date(Date.now() + 45 * 60 * 1000);
    }

    if (status === 'preparing' && !order.estimatedDelivery) {
      order.estimatedDelivery = new Date(Date.now() + 30 * 60 * 1000);
    }

    await order.save();

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: `ORDER_STATUS_${status.toUpperCase()}`,
      entityType: 'Order',
      entityId: order._id.toString(),
      details: { previousStatus, status },
    });

    const userEmail = (order.user as unknown as { email: string })?.email;
    if (userEmail) {
      sendOrderStatusUpdate(userEmail, order._id.toString(), status);
    }

    const updatedOrder = await Order.findById(order._id)
      .populate('items.food', 'name price image')
      .populate('user', 'name email');

    res.status(200).json({ status: 'success', data: { order: updatedOrder } });
  } catch (error) {
    next(error);
  }
};

export const processPayment = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId, paymentMethod, transactionId } = req.body;

    const order = await Order.findById(orderId);
    if (!order) throw createError('Order not found', 404);

    // Only order owner or same-org cashier/admin can mark payment
    const isCustomerOwner = order.user?.toString() === req.user!._id.toString();
    const isStaffCashier =
      ['cashier', 'business_owner', 'restaurant_admin', 'branch_manager', 'admin', 'super_admin'].includes(
        req.user!.role
      ) &&
      (req.user!.role === 'super_admin' ||
        order.organizationId?.toString() === req.user!.organizationId?.toString());

    if (!isCustomerOwner && !isStaffCashier) {
      throw createError('Not authorized to record payment for this order', 403);
    }

    // Customers cannot self-mark an unpaid order as 'paid' without verified provider callback/cashier
    if (isCustomerOwner && !isStaffCashier) {
      throw createError(
        'Direct client payment confirmation is disabled. Use /api/payments/initiate and provider verification.',
        403
      );
    }

    order.payment = {
      method: paymentMethod,
      status: 'paid',
      transactionId,
      paidAt: new Date(),
      confirmedBy: req.user!._id,
    };
    await order.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'PAYMENT_COLLECTED',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: { method: paymentMethod, amount: order.totalAmount },
    });

    res.status(200).json({ status: 'success', message: 'Payment processed', data: { order } });
  } catch (error) {
    next(error);
  }
};
