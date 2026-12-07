import { Response, NextFunction } from 'express';
import { DeliveryAssignment } from '../models/DeliveryAssignment.model';
import { Order } from '../models/Order.model';
import { User } from '../models/User.model';
import { createError } from '../middlewares/error.middleware';
import { AuditLog } from '../models/AuditLog.model';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';
import { emitDeliveryUpdate } from '../services/socket.service';

/**
 * Get delivery assignments & unassigned delivery queue
 * Dispatcher / Manager / Owner gets branch queue + unassigned orders; Driver gets ONLY their assigned deliveries.
 */
export const getDeliveries = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user!;
    const { status } = req.query;
    const tenant = getTenantFilter(req, true);
    const query: Record<string, any> = {
      ...tenant,
    };

    if (user.role === 'driver') {
      query.driverId = user._id;
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    const assignments = await DeliveryAssignment.find(query)
      .populate({
        path: 'orderId',
        populate: { path: 'items.food', select: 'name price image' },
      })
      .populate('driverId', 'name phone employeeId')
      .sort({ createdAt: -1 });

    let unassignedOrders: any[] = [];
    if (user.role !== 'driver') {
      const assignedOrderIds = await DeliveryAssignment.distinct('orderId', {
        organizationId: tenant.organizationId,
        status: { $nin: ['cancelled', 'failed'] },
      });

      unassignedOrders = await Order.find({
        ...tenant,
        orderType: 'delivery',
        status: { $nin: ['delivered', 'cancelled'] },
        _id: { $nin: assignedOrderIds },
      })
        .populate('items.food', 'name price image')
        .populate('user', 'name phone')
        .sort({ createdAt: -1 })
        .lean();
    }

    res.json({ success: true, assignments, unassignedOrders });
  } catch (error) {
    next(error);
  }
};

/**
 * Get available drivers within the caller's organization/branch
 */
export const getAvailableDrivers = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, false);
    const drivers = await User.find({
      ...tenant,
      role: 'driver',
      isActive: true,
      registrationStatus: 'active',
    }).select('name email phone employeeId branchId');

    res.json({ success: true, drivers });
  } catch (error) {
    next(error);
  }
};

/**
 * Assign or reassign driver to order (Dispatcher / Manager / Owner only)
 */
export const assignDriver = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId, driverId, deliveryNotes } = req.body;

    if (!orderId || !driverId) {
      throw createError('Order ID and Driver ID are required', 400);
    }

    const [order, driver] = await Promise.all([
      Order.findById(orderId).populate('user', 'name phone'),
      User.findById(driverId),
    ]);

    if (!order) {
      throw createError('Order not found', 404);
    }
    assertTenantRecord(req, order.organizationId, 'Order');

    if (
      !driver ||
      driver.role !== 'driver' ||
      driver.isActive === false ||
      driver.registrationStatus === 'suspended'
    ) {
      throw createError('Selected user is not an active driver', 400);
    }
    assertTenantRecord(req, driver.organizationId, 'Driver');

    if (
      order.branchId &&
      driver.branchId &&
      order.branchId.toString() !== driver.branchId.toString() &&
      req.user!.role !== 'business_owner' &&
      req.user!.role !== 'super_admin'
    ) {
      throw createError('Driver is not assigned to the same branch as this order', 403);
    }

    let assignment = await DeliveryAssignment.findOne({ orderId: order._id });
    const customerName = (order.user as any)?.name || req.body.customerName || 'Customer';
    const customerPhone = order.phone || (order.user as any)?.phone || req.body.customerPhone;
    const deliveryAddress = order.deliveryAddress || req.body.deliveryAddress || 'Address on file';

    if (assignment) {
      assignment.driverId = driver._id;
      assignment.driverName = driver.name;
      assignment.driverPhone = driver.phone;
      assignment.dispatcherId = req.user!._id;
      assignment.dispatcherName = req.user!.name;
      assignment.status = 'assigned';
      assignment.assignedAt = new Date();
      if (deliveryNotes) assignment.deliveryNotes = deliveryNotes;
      await assignment.save();
    } else {
      assignment = await DeliveryAssignment.create({
        orderId: order._id,
        driverId: driver._id,
        driverName: driver.name,
        driverPhone: driver.phone,
        dispatcherId: req.user!._id,
        dispatcherName: req.user!.name,
        branchId: order.branchId,
        organizationId: order.organizationId,
        deliveryAddress,
        customerName,
        customerPhone,
        status: 'assigned',
        assignedAt: new Date(),
        deliveryNotes,
      });
    }

    order.deliveryStatus = 'assigned';
    order.tracking = {
      ...(order.tracking || {}),
      assignedDriver: driver.name,
      driverPhone: driver.phone,
    };
    await order.save();

    emitDeliveryUpdate(
      order.branchId?.toString(),
      driver._id.toString(),
      'delivery_assigned',
      {
        assignmentId: assignment._id,
        orderId: order._id,
        orderNumber: order.orderNumber,
        driverId: driver._id,
        driverName: driver.name,
      }
    );

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: order.organizationId,
      branchId: order.branchId,
      action: 'DELIVERY_ASSIGNED',
      entityType: 'DeliveryAssignment',
      entityId: assignment._id.toString(),
      details: { driverId: driver._id.toString(), driverName: driver.name, orderId: order._id.toString() },
    });

    res.json({
      success: true,
      message: `Delivery assigned to ${driver.name}`,
      assignment,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Driver/Dispatcher updates delivery status (accepted -> picked_up -> in_transit -> delivered | failed | cancelled)
 */
export const updateDeliveryStatus = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { status, failureReason } = req.body;
    const user = req.user!;

    const assignment = await DeliveryAssignment.findById(id);
    if (!assignment) throw createError('Delivery assignment not found', 404);
    assertTenantRecord(req, assignment.organizationId, 'DeliveryAssignment');

    if (user.role === 'driver' && assignment.driverId?.toString() !== user._id.toString()) {
      throw createError('Access denied: You are not assigned to this delivery', 403);
    }

    const validStatuses = ['accepted', 'picked_up', 'in_transit', 'delivered', 'failed', 'cancelled'];
    if (!validStatuses.includes(status)) {
      throw createError(`Invalid delivery status: ${status}`, 400);
    }

    assignment.status = status;

    const orderUpdate: Record<string, any> = {};
    if (status === 'accepted') {
      assignment.acceptedAt = new Date();
      orderUpdate.deliveryStatus = 'assigned';
    } else if (status === 'picked_up') {
      assignment.pickedUpAt = new Date();
      orderUpdate.status = 'out_for_delivery';
      orderUpdate.deliveryStatus = 'picked_up';
    } else if (status === 'in_transit') {
      if (!assignment.pickedUpAt) assignment.pickedUpAt = new Date();
      orderUpdate.status = 'out_for_delivery';
      orderUpdate.deliveryStatus = 'on_the_way';
    } else if (status === 'delivered') {
      assignment.deliveredAt = new Date();
      orderUpdate.status = 'delivered';
      orderUpdate.deliveryStatus = 'delivered';
      orderUpdate['tracking.deliveredAt'] = new Date();
    } else if (status === 'failed') {
      assignment.failedAt = new Date();
      assignment.failureReason = failureReason || 'Delivery attempt failed';
      orderUpdate.deliveryStatus = 'failed';
    } else if (status === 'cancelled') {
      orderUpdate.deliveryStatus = 'cancelled';
    }

    await assignment.save();
    if (Object.keys(orderUpdate).length > 0) {
      await Order.findByIdAndUpdate(assignment.orderId, { $set: orderUpdate });
    }

    emitDeliveryUpdate(
      assignment.branchId?.toString(),
      assignment.driverId?.toString(),
      'delivery_status_updated',
      {
        assignmentId: assignment._id,
        orderId: assignment.orderId,
        status,
        failureReason: assignment.failureReason,
      }
    );

    await AuditLog.create({
      userId: user._id,
      userName: user.name,
      userRole: user.role,
      organizationId: assignment.organizationId,
      branchId: assignment.branchId,
      action: `DELIVERY_${status.toUpperCase()}`,
      entityType: 'DeliveryAssignment',
      entityId: assignment._id.toString(),
      details: { status, failureReason },
    });

    res.json({
      success: true,
      message: `Status updated to ${status}`,
      assignment,
    });
  } catch (error) {
    next(error);
  }
};
