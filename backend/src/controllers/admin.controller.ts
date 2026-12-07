import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Order } from '../models/Order.model';
import { User } from '../models/User.model';
import { Food } from '../models/Food.model';
import { AuditLog } from '../models/AuditLog.model';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';
import { createError } from '../middlewares/error.middleware';

export const getDashboardStats = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tenantFilter = getTenantFilter(req, false);
    const orgMatch: Record<string, any> = {};
    if (tenantFilter.organizationId) {
      orgMatch.organizationId = new mongoose.Types.ObjectId(
        tenantFilter.organizationId.toString()
      );
    }

    const [
      totalOrders,
      totalUsers,
      totalFoods,
      pendingOrders,
      todayOrders,
      revenueResult,
      todayRevenueResult,
    ] = await Promise.all([
      Order.countDocuments(tenantFilter),
      User.countDocuments({ ...tenantFilter, role: { $ne: 'guest' } }),
      Food.countDocuments(tenantFilter),
      Order.countDocuments({ ...tenantFilter, status: 'pending' }),
      Order.countDocuments({ ...tenantFilter, createdAt: { $gte: today } }),
      Order.aggregate([
        { $match: { ...orgMatch, status: { $ne: 'cancelled' } } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Order.aggregate([
        { $match: { ...orgMatch, createdAt: { $gte: today }, status: { $ne: 'cancelled' } } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
    ]);

    const totalRevenue = revenueResult[0]?.total || 0;
    const todayRevenue = todayRevenueResult[0]?.total || 0;

    res.status(200).json({
      status: 'success',
      data: {
        totalOrders,
        totalRevenue,
        totalUsers,
        totalFoods,
        pendingOrders,
        todayOrders,
        todayRevenue,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getAllUsers = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const filter = getTenantFilter(req, false);
    const users = await User.find(filter).select('-password').sort({ createdAt: -1 });

    res.status(200).json({
      status: 'success',
      results: users.length,
      data: { users },
    });
  } catch (error) {
    next(error);
  }
};

export const getRevenueAnalytics = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const last7Days = new Date();
    last7Days.setDate(last7Days.getDate() - 7);

    const tenantFilter = getTenantFilter(req, false);
    const orgMatch: Record<string, any> = {};
    if (tenantFilter.organizationId) {
      orgMatch.organizationId = new mongoose.Types.ObjectId(
        tenantFilter.organizationId.toString()
      );
    }

    const dailyRevenue = await Order.aggregate([
      {
        $match: {
          ...orgMatch,
          createdAt: { $gte: last7Days },
          status: { $ne: 'cancelled' },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          revenue: { $sum: '$totalAmount' },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const ordersByStatus = await Order.aggregate([
      { $match: orgMatch },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
        },
      },
    ]);

    res.status(200).json({
      status: 'success',
      data: {
        dailyRevenue,
        ordersByStatus,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const confirmPayment = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId } = req.params;
    const { transactionId } = req.body;

    const order = await Order.findById(orderId);
    if (!order) {
      throw createError('Order not found', 404);
    }

    assertTenantRecord(req, order.organizationId, 'Order');

    order.payment.status = 'paid';
    order.payment.paidAt = new Date();
    order.payment.transactionId = transactionId || `MANUAL-${Date.now()}`;
    order.payment.confirmedBy = req.user?._id;

    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push({
      status: 'payment_confirmed',
      timestamp: new Date(),
      note: `Payment confirmed manually${transactionId ? ` - TxID: ${transactionId}` : ''}`,
    });

    await order.save();

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'PAYMENT_CONFIRMED_MANUAL',
      entityType: 'Order',
      entityId: order._id.toString(),
      details: { amount: order.totalAmount, transactionId: order.payment.transactionId },
    });

    res.status(200).json({
      status: 'success',
      message: 'Payment confirmed successfully',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

export const assignDriver = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId } = req.params;
    const { driverName, driverPhone, estimatedMinutes } = req.body;

    const order = await Order.findById(orderId);
    if (!order) {
      throw createError('Order not found', 404);
    }

    assertTenantRecord(req, order.organizationId, 'Order');

    const estimatedArrival = new Date();
    estimatedArrival.setMinutes(estimatedArrival.getMinutes() + (estimatedMinutes || 30));

    order.tracking = {
      assignedDriver: driverName,
      driverPhone: driverPhone,
      estimatedArrival: estimatedArrival,
    };

    order.status = 'out_for_delivery';
    order.estimatedDelivery = estimatedArrival;

    if (!order.statusHistory) order.statusHistory = [];
    order.statusHistory.push({
      status: 'out_for_delivery',
      timestamp: new Date(),
      note: `Assigned to ${driverName} (${driverPhone})`,
    });

    await order.save();

    res.status(200).json({
      status: 'success',
      message: 'Driver assigned successfully',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};

export const getOrderDetails = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId } = req.params;

    const order = await Order.findById(orderId)
      .populate('items.food')
      .populate('user', 'name email phone');

    if (!order) {
      throw createError('Order not found', 404);
    }

    assertTenantRecord(req, order.organizationId, 'Order');

    res.status(200).json({
      status: 'success',
      data: { order },
    });
  } catch (error) {
    next(error);
  }
};
