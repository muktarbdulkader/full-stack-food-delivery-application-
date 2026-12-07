import { Response, NextFunction } from 'express';
import { Order } from '../models/Order.model';
import { RestaurantTable } from '../models/RestaurantTable.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import {
  emitOrderStatusUpdate,
  emitTableStatusUpdate,
  getIO,
} from '../services/socket.service';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

// ─── GET Active Kitchen Orders ───────────────────────────────────────────────
export const getKitchenOrders = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { station } = req.query;

    const filter: Record<string, any> = {
      ...getTenantFilter(req, true),
      status: { $in: ['pending', 'confirmed', 'preparing', 'ready'] },
    };
    if (station && station !== 'all') filter['items.station'] = station;

    const orders = await Order.find(filter)
      .populate('items.food', 'name image category')
      .populate('tableId', 'tableNumber diningArea')
      .sort({ createdAt: 1 })
      .lean();

    res.status(200).json({ status: 'success', data: { orders } });
  } catch (error) {
    next(error);
  }
};

// ─── GET Single Kitchen Order ─────────────────────────────────────────────────
export const getKitchenOrder = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('items.food', 'name image category')
      .populate('tableId', 'tableNumber diningArea');

    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    res.status(200).json({ status: 'success', data: { order } });
  } catch (error) {
    next(error);
  }
};

// ─── ACCEPT Kitchen Ticket (PENDING -> ACCEPTED) ──────────────────────────────
export const acceptKitchenOrder = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    order.kitchenStatus = 'accepted';
    if (order.status === 'pending') {
      order.status = 'confirmed';
    }
    order.items.forEach((item) => {
      if (item.prepStatus === 'pending' || !item.prepStatus) {
        item.prepStatus = 'accepted';
      }
    });
    order.statusHistory = order.statusHistory ?? [];
    order.statusHistory.push({
      status: 'accepted',
      timestamp: new Date(),
      note: 'Ticket accepted by kitchen',
    });
    await order.save();

    if (order.tableId || order.branchId) {
      emitOrderStatusUpdate(
        order.tableId?.toString() || '',
        order._id.toString(),
        'accepted',
        order.branchId?.toString()
      );
    }

    res.status(200).json({
      status: 'success',
      message: 'Kitchen ticket accepted',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── START Preparation (PENDING/CONFIRMED/ACCEPTED -> PREPARING) ───────────────
export const startPreparation = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    if (!['confirmed', 'pending'].includes(order.status)) {
      throw createError(`Cannot start preparation for order in status: ${order.status}`, 400);
    }

    order.status = 'preparing';
    order.kitchenStatus = 'preparing';
    order.preparationStartedAt = new Date();
    order.items.forEach((item) => {
      if (!item.isKitchenReady) {
        item.prepStatus = 'preparing';
      }
    });
    order.statusHistory = order.statusHistory ?? [];
    order.statusHistory.push({ status: 'preparing', timestamp: new Date() });
    await order.save();

    if (order.tableId || order.branchId) {
      emitOrderStatusUpdate(
        order.tableId?.toString() || '',
        order._id.toString(),
        'preparing',
        order.branchId?.toString()
      );
    }

    res.status(200).json({
      status: 'success',
      message: 'Preparation started',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── MARK Individual Item Ready ───────────────────────────────────────────────
export const markItemReady = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id, itemIndex } = req.params;
    const order = await Order.findById(id);
    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    const idx = parseInt(itemIndex, 10);
    if (isNaN(idx) || idx < 0 || idx >= order.items.length) {
      throw createError('Invalid item index', 400);
    }

    order.items[idx].isKitchenReady = true;
    order.items[idx].prepStatus = 'ready';
    order.items[idx].servingStatus = 'ready';

    const allReady = order.items.every((item) => item.isKitchenReady);

    if (allReady) {
      order.status = 'ready';
      order.kitchenStatus = 'ready';
      order.servingStatus = 'ready_to_serve';
      order.readyAt = new Date();
      order.statusHistory = order.statusHistory ?? [];
      order.statusHistory.push({ status: 'ready', timestamp: new Date() });

      if (order.tableId) {
        const table = await RestaurantTable.findById(order.tableId);
        if (table && table.status !== 'waiting_for_payment') {
          table.status = 'food_ready';
          await table.save();
          emitTableStatusUpdate(
            table.branchId.toString(),
            table._id.toString(),
            'food_ready',
            table.organizationId.toString()
          );
        }
      }

      const io = getIO();
      if (io && order.branchId) {
        io.to(`waiters_${order.branchId.toString()}`).emit('order_ready', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          tableNumber: order.tableNumber,
          branchId: order.branchId,
        });
      }
      if (order.tableId || order.branchId) {
        emitOrderStatusUpdate(
          order.tableId?.toString() || '',
          order._id.toString(),
          'ready',
          order.branchId?.toString()
        );
      }
    }

    await order.save();

    res.status(200).json({
      status: 'success',
      message: allReady ? 'All items ready — order marked READY' : 'Item marked ready',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── MARK Entire Order Ready ──────────────────────────────────────────────────
export const markOrderReady = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    if (!['pending', 'confirmed', 'preparing'].includes(order.status)) {
      throw createError(`Order is already ${order.status}`, 400);
    }

    order.items.forEach((item) => {
      item.isKitchenReady = true;
      item.prepStatus = 'ready';
      item.servingStatus = 'ready';
    });
    order.status = 'ready';
    order.kitchenStatus = 'ready';
    order.servingStatus = 'ready_to_serve';
    order.readyAt = new Date();
    order.statusHistory = order.statusHistory ?? [];
    order.statusHistory.push({ status: 'ready', timestamp: new Date() });
    await order.save();

    if (order.tableId) {
      const table = await RestaurantTable.findById(order.tableId);
      if (table && table.status !== 'waiting_for_payment') {
        table.status = 'food_ready';
        await table.save();
        emitTableStatusUpdate(
          table.branchId.toString(),
          table._id.toString(),
          'food_ready',
          table.organizationId.toString()
        );
      }
    }

    const io = getIO();
    if (io && order.branchId) {
      io.to(`waiters_${order.branchId.toString()}`).emit('order_ready', {
        orderId: order._id,
        orderNumber: order.orderNumber,
        tableNumber: order.tableNumber,
        branchId: order.branchId,
      });
    }
    if (order.tableId || order.branchId) {
      emitOrderStatusUpdate(
        order.tableId?.toString() || '',
        order._id.toString(),
        'ready',
        order.branchId?.toString()
      );
    }

    res.status(200).json({
      status: 'success',
      message: 'Order marked as READY',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── CANCEL from Kitchen ──────────────────────────────────────────────────────
export const cancelKitchenOrder = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { reason } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) throw createError('Order not found', 404);
    assertTenantRecord(req, order.organizationId, 'Order');

    if (['served', 'delivered', 'cancelled'].includes(order.status)) {
      throw createError(`Cannot cancel order with status: ${order.status}`, 400);
    }

    order.status = 'cancelled';
    order.statusHistory = order.statusHistory ?? [];
    order.statusHistory.push({
      status: 'cancelled',
      timestamp: new Date(),
      note: reason || 'Cancelled from KDS',
    });
    await order.save();

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'ORDER_CANCELLED_KITCHEN',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: { reason },
    });

    if (order.tableId || order.branchId) {
      emitOrderStatusUpdate(
        order.tableId?.toString() || '',
        order._id.toString(),
        'cancelled',
        order.branchId?.toString()
      );
    }

    res.status(200).json({
      status: 'success',
      message: 'Order cancelled',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

// ─── GET Kitchen Stats ────────────────────────────────────────────────────────
export const getKitchenStats = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const filter: Record<string, any> = {
      ...getTenantFilter(req, true),
    };

    const [pending, confirmed, preparing, ready, served] = await Promise.all([
      Order.countDocuments({ ...filter, status: 'pending' }),
      Order.countDocuments({ ...filter, status: 'confirmed' }),
      Order.countDocuments({ ...filter, status: 'preparing' }),
      Order.countDocuments({ ...filter, status: 'ready' }),
      Order.countDocuments({ ...filter, status: 'served' }),
    ]);

    res.status(200).json({
      status: 'success',
      data: { stats: { pending, confirmed, preparing, ready, served } },
    });
  } catch (error) {
    next(error);
  }
};
