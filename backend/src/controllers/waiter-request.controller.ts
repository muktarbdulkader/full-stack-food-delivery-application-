import { Response, NextFunction } from 'express';
import { WaiterRequest } from '../models/WaiterRequest.model';
import { Order } from '../models/Order.model';
import { RestaurantTable } from '../models/RestaurantTable.model';
import { TableSession } from '../models/TableSession.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';
import {
  emitOrderStatusUpdate,
  emitTableStatusUpdate,
  emitWaiterCall,
} from '../services/socket.service';

export const getWaiterRequests = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { status } = req.query;
    const filter: Record<string, any> = {
      ...getTenantFilter(req, true),
    };

    if (status) filter.status = status;
    else filter.status = { $in: ['pending', 'acknowledged'] };

    const requests = await WaiterRequest.find(filter)
      .populate('tableId', 'name diningArea')
      .populate('assignedStaffId', 'name')
      .sort({ createdAt: -1 });

    res.status(200).json({
      status: 'success',
      results: requests.length,
      data: { requests },
    });
  } catch (error) {
    next(error);
  }
};

export const updateWaiterRequestStatus = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const waiterRequest = await WaiterRequest.findById(id);
    if (!waiterRequest) throw createError('Waiter request not found', 404);

    assertTenantRecord(req, waiterRequest.organizationId, 'WaiterRequest');

    waiterRequest.status = status;
    if (status === 'acknowledged') {
      waiterRequest.acknowledgedAt = new Date();
      waiterRequest.assignedStaffId = req.user?._id;
    } else if (status === 'resolved') {
      waiterRequest.resolvedAt = new Date();
    }

    await waiterRequest.save();

    res.status(200).json({
      status: 'success',
      message: `Request marked as ${status}`,
      data: { request: waiterRequest },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Dedicated Waiter Endpoint: Retrieve kitchen-ready food orders (no KDS permission leakage)
 * GET /api/waiters/ready-orders
 */
export const getWaiterReadyOrders = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const orders = await Order.find({
      ...tenant,
      orderType: { $in: ['dine_in', 'takeaway'] },
      $or: [{ status: 'ready' }, { servingStatus: 'ready_to_serve' }],
    })
      .populate('items.food', 'name image price category')
      .populate('tableId', 'tableNumber name diningArea status')
      .sort({ readyAt: 1, createdAt: 1 })
      .lean();

    res.status(200).json({
      status: 'success',
      results: orders.length,
      data: { orders },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Dedicated Waiter Endpoint: View active floor orders & kitchen progress
 * GET /api/waiters/active-orders
 */
export const getWaiterActiveOrders = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const orders = await Order.find({
      ...tenant,
      orderType: 'dine_in',
      status: { $in: ['pending', 'confirmed', 'preparing', 'ready', 'served'] },
    })
      .populate('items.food', 'name image price category')
      .populate('tableId', 'tableNumber name diningArea status')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.status(200).json({
      status: 'success',
      results: orders.length,
      data: { orders },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Dedicated Waiter Endpoint: Mark a ready dish/order as SERVED to the table
 * PATCH /api/waiters/orders/:id/serve
 */
export const markOrderServedByWaiter = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const order = await Order.findById(id);
    if (!order) throw createError('Order not found', 404);

    assertTenantRecord(req, order.organizationId, 'Order');

    order.status = 'served';
    order.servingStatus = 'served';
    order.servedAt = new Date();
    order.items.forEach((item) => {
      item.servingStatus = 'served';
    });
    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({
      status: 'served',
      timestamp: new Date(),
      note: `Served by ${req.user?.name || 'Waiter'}`,
    });
    await order.save();

    if (order.tableId) {
      const table = await RestaurantTable.findById(order.tableId);
      if (table && table.status !== 'waiting_for_payment') {
        table.status = 'occupied';
        await table.save();
        emitTableStatusUpdate(
          table.branchId.toString(),
          table._id.toString(),
          'occupied',
          table.organizationId.toString()
        );
      }
      emitOrderStatusUpdate(
        order.tableId.toString(),
        order._id.toString(),
        'served',
        order.branchId?.toString()
      );
    }

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'FOOD_SERVED',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: { orderNumber: order.orderNumber, tableNumber: order.tableNumber },
    });

    res.status(200).json({
      status: 'success',
      message: 'Order marked as served',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Authoritative Dining Tab & Orders for a Table
 * GET /api/waiters/tables/:tableId/tab
 */
export const getWaiterTableTab = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { tableId } = req.params;
    const table = await RestaurantTable.findById(tableId);
    if (!table) throw createError('Table not found', 404);
    assertTenantRecord(req, table.organizationId, 'RestaurantTable');

    const session = await TableSession.findOne({
      tableId: table._id,
      status: { $in: ['active', 'billing'] },
    }).populate({
      path: 'orders',
      populate: { path: 'items.food', select: 'name price image' },
    });

    res.status(200).json({
      status: 'success',
      data: {
        table,
        session,
        orders: session?.orders || [],
        totalAmount: session?.totalAmount || 0,
        paidAmount: session?.paidAmount || 0,
        balanceDue: session?.balanceDue || 0,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Request Customer Bill for a Table (Notifies Cashier)
 * POST /api/waiters/tables/:tableId/request-bill
 */
export const waiterRequestTableBill = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { tableId } = req.params;
    const table = await RestaurantTable.findById(tableId);
    if (!table) throw createError('Table not found', 404);
    assertTenantRecord(req, table.organizationId, 'RestaurantTable');

    const session = await TableSession.findOne({
      tableId: table._id,
      status: { $in: ['active', 'billing'] },
    });
    if (!session) {
      throw createError('No active dining session on this table', 400);
    }

    session.status = 'billing';
    await session.save();

    table.status = 'waiting_for_payment';
    await table.save();

    const billAlert = await WaiterRequest.create({
      organizationId: table.organizationId,
      branchId: table.branchId,
      tableId: table._id,
      tableNumber: table.tableNumber,
      tableSessionId: session._id,
      requestType: 'bill',
      status: 'pending',
      note: `Waiter ${req.user?.name || ''} requested bill. Balance Due: ETB ${session.balanceDue}`,
    });

    emitWaiterCall(table.branchId.toString(), {
      id: billAlert._id,
      tableNumber: table.tableNumber,
      requestType: 'bill',
      totalDue: session.balanceDue,
      createdAt: billAlert.createdAt,
    });
    emitTableStatusUpdate(
      table.branchId.toString(),
      table._id.toString(),
      'waiting_for_payment',
      table.organizationId.toString()
    );

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: table.organizationId,
      branchId: table.branchId,
      action: 'BILL_REQUESTED',
      entityType: 'TableSession',
      entityId: session._id.toString(),
      details: { tableNumber: table.tableNumber, balanceDue: session.balanceDue },
    });

    res.status(200).json({
      status: 'success',
      message: `Bill requested for Table #${table.tableNumber}`,
      data: { table, session },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Transfer active TableSession & Orders to another available table in same branch
 * POST /api/waiters/tables/transfer
 */
export const transferTableSession = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { fromTableId, toTableId } = req.body;
    if (!fromTableId || !toTableId || fromTableId === toTableId) {
      throw createError('Valid source and destination table IDs are required', 400);
    }

    const [fromTable, toTable] = await Promise.all([
      RestaurantTable.findById(fromTableId),
      RestaurantTable.findById(toTableId),
    ]);

    if (!fromTable || !toTable) {
      throw createError('Source or destination table not found', 404);
    }

    assertTenantRecord(req, fromTable.organizationId, 'Source Table');
    assertTenantRecord(req, toTable.organizationId, 'Destination Table');

    if (fromTable.branchId.toString() !== toTable.branchId.toString()) {
      throw createError('Tables must belong to the same branch', 400);
    }

    if (toTable.status !== 'available' && toTable.currentSessionId) {
      throw createError(`Destination Table #${toTable.tableNumber} is already occupied`, 400);
    }

    const session = await TableSession.findOne({
      tableId: fromTable._id,
      status: { $in: ['active', 'billing'] },
    });

    if (!session) {
      throw createError('No active session on source table to transfer', 400);
    }

    session.tableId = toTable._id;
    session.tableNumber = toTable.tableNumber;
    await session.save();

    await Order.updateMany(
      { tableSessionId: session._id },
      { $set: { tableId: toTable._id, tableNumber: toTable.tableNumber } }
    );

    const prevStatus = fromTable.status;
    toTable.currentSessionId = session._id;
    toTable.status = prevStatus === 'available' ? 'occupied' : prevStatus;
    await toTable.save();

    fromTable.currentSessionId = undefined;
    fromTable.status = 'cleaning';
    await fromTable.save();

    emitTableStatusUpdate(
      fromTable.branchId.toString(),
      fromTable._id.toString(),
      'cleaning',
      fromTable.organizationId.toString()
    );
    emitTableStatusUpdate(
      toTable.branchId.toString(),
      toTable._id.toString(),
      toTable.status,
      toTable.organizationId.toString()
    );

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: fromTable.organizationId,
      branchId: fromTable.branchId,
      action: 'TABLE_TRANSFERRED',
      entityType: 'TableSession',
      entityId: session._id.toString(),
      details: {
        fromTable: fromTable.tableNumber,
        toTable: toTable.tableNumber,
      },
    });

    res.status(200).json({
      status: 'success',
      message: `Transferred Table #${fromTable.tableNumber} to Table #${toTable.tableNumber}`,
      data: { fromTable, toTable, session },
    });
  } catch (error) {
    next(error);
  }
};
