import { Response, NextFunction } from 'express';
import { Organization } from '../models/Organization.model';
import { Branch } from '../models/Branch.model';
import { RestaurantTable } from '../models/RestaurantTable.model';
import { Order } from '../models/Order.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
} from '../middlewares/tenant.middleware';

export const getOrganizationProfile = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const orgId = req.tenantScope?.organizationId || req.user?.organizationId;
    if (!orgId) {
      throw createError('Organization not found for user', 404);
    }

    const org = await Organization.findById(orgId);
    if (!org) {
      throw createError('Organization not found', 404);
    }

    const branches = await Branch.find({ organizationId: org._id, isActive: true });

    res.status(200).json({
      status: 'success',
      data: {
        organization: org,
        branches,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const createBranch = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { name, code, phone, email, address, operatingHours, diningAreas } = req.body;
    const orgId = req.tenantScope?.organizationId || req.user?.organizationId;

    if (!orgId) {
      throw createError('Organization ID required to create a branch', 403);
    }

    const org = await Organization.findById(orgId);
    if (!org) {
      throw createError('Organization not found', 404);
    }

    const existingBranch = await Branch.findOne({ organizationId: org._id, code });
    if (existingBranch) {
      throw createError(`Branch with code ${code} already exists`, 400);
    }

    const branch = await Branch.create({
      organizationId: org._id,
      name,
      code,
      phone,
      email,
      address,
      operatingHours,
      diningAreas: diningAreas || ['Main Hall', 'VIP Section', 'Patio'],
    });

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: org._id,
      branchId: branch._id,
      action: 'BRANCH_CREATED',
      entityType: 'Branch',
      entityId: branch._id.toString(),
      details: { name, code },
    });

    res.status(201).json({
      status: 'success',
      message: `Branch '${name}' created successfully`,
      data: { branch },
    });
  } catch (error) {
    next(error);
  }
};

export const getBranches = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const orgId =
      req.user && req.user.role !== 'super_admin'
        ? req.user.organizationId
        : req.query.organizationId;

    const filter: Record<string, any> = { isActive: true };
    if (orgId) {
      filter.organizationId = orgId;
    }

    const branches = await Branch.find(filter).sort({ isMainBranch: -1, name: 1 });
    res.status(200).json({
      status: 'success',
      results: branches.length,
      data: { branches },
    });
  } catch (error) {
    next(error);
  }
};

export const getBranchDashboardStats = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { branchId } = req.params;

    const branch = await Branch.findById(branchId);
    if (!branch) throw createError('Branch not found', 404);

    assertTenantRecord(req, branch.organizationId, 'Branch');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      totalTables,
      occupiedTables,
      availableTables,
      todayOrders,
      todayRevenueResult,
      activeDineInSessions,
    ] = await Promise.all([
      RestaurantTable.countDocuments({ branchId, isActive: true }),
      RestaurantTable.countDocuments({
        branchId,
        status: { $in: ['occupied', 'waiting_for_food', 'waiting_for_payment'] },
        isActive: true,
      }),
      RestaurantTable.countDocuments({ branchId, status: 'available', isActive: true }),
      Order.countDocuments({ branchId, createdAt: { $gte: today } }),
      Order.aggregate([
        { $match: { branchId: branch._id, createdAt: { $gte: today }, status: { $ne: 'cancelled' } } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      RestaurantTable.countDocuments({ branchId, currentSessionId: { $exists: true } }),
    ]);

    const todayRevenue = todayRevenueResult[0]?.total || 0;

    res.status(200).json({
      status: 'success',
      data: {
        branch: { id: branch._id, name: branch.name, code: branch.code },
        tables: {
          total: totalTables,
          occupied: occupiedTables,
          available: availableTables,
          activeSessions: activeDineInSessions,
        },
        orders: {
          todayCount: todayOrders,
          todayRevenue,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};
