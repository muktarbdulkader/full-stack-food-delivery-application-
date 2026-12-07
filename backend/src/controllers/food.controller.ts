import { Response, NextFunction } from 'express';
import { Food } from '../models/Food.model';
import { AuditLog } from '../models/AuditLog.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

export const getAllFoods = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { category, available, organizationId, branchId } = req.query;

    const filter: Record<string, unknown> = {};
    if (category) filter.category = category;
    if (available !== undefined) filter.isAvailable = available === 'true';

    const user = req.user as any;
    if (user && user.role !== 'user' && user.role !== 'guest') {
      if (user.role !== 'super_admin' && user.organizationId) {
        filter.organizationId = user.organizationId;
      } else if (organizationId) {
        filter.organizationId = organizationId;
      }
    } else if (organizationId) {
      filter.organizationId = organizationId;
    }

    if (branchId) filter.branchId = branchId;

    const foods = await Food.find(filter).sort({ createdAt: -1 });

    res.status(200).json({
      status: 'success',
      results: foods.length,
      data: { foods },
    });
  } catch (error) {
    next(error);
  }
};

export const getFoodById = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const food = await Food.findById(req.params.id);

    if (!food) {
      throw createError('Food not found', 404);
    }

    const user = req.user as any;
    if (user && user.role !== 'user' && user.role !== 'guest' && user.role !== 'super_admin') {
      if (user.organizationId && food.organizationId?.toString() !== user.organizationId.toString()) {
        throw createError('Access denied: menu item belongs to another organization', 403);
      }
    }

    res.status(200).json({
      status: 'success',
      data: { food },
    });
  } catch (error) {
    next(error);
  }
};

export const createFood = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { name, description, price, category, image, isAvailable, kitchenStation, portions, extras } =
      req.body;
    const tenantFilter = getTenantFilter(req, true);

    const food = await Food.create({
      name,
      description,
      price,
      category,
      image,
      isAvailable: isAvailable ?? true,
      kitchenStation: kitchenStation || 'Main Kitchen',
      portions,
      extras,
      organizationId: tenantFilter.organizationId,
      branchId: tenantFilter.branchId,
    });

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: food.organizationId,
      branchId: food.branchId,
      action: 'MENU_ITEM_CREATED',
      entityType: 'Food',
      entityId: food._id.toString(),
      details: { name: food.name, price: food.price, category: food.category },
    });

    res.status(201).json({
      status: 'success',
      data: { food },
    });
  } catch (error) {
    next(error);
  }
};

export const updateFood = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const existing = await Food.findById(req.params.id);
    if (!existing) {
      throw createError('Food not found', 404);
    }

    assertTenantRecord(req, existing.organizationId, 'Menu Item');

    const { organizationId: _ignoredOrg, ...updatePayload } = req.body;
    const food = await Food.findByIdAndUpdate(req.params.id, updatePayload, {
      new: true,
      runValidators: true,
    });

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      action: 'MENU_ITEM_UPDATED',
      entityType: 'Food',
      entityId: existing._id.toString(),
      details: { name: food?.name, price: food?.price },
    });

    res.status(200).json({
      status: 'success',
      data: { food },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteFood = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const existing = await Food.findById(req.params.id);
    if (!existing) {
      throw createError('Food not found', 404);
    }

    assertTenantRecord(req, existing.organizationId, 'Menu Item');
    await Food.findByIdAndDelete(req.params.id);

    await AuditLog.create({
      userId: req.user?._id,
      userName: req.user?.name,
      userRole: req.user?.role,
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      action: 'MENU_ITEM_DELETED',
      entityType: 'Food',
      entityId: existing._id.toString(),
      details: { name: existing.name },
    });

    res.status(204).json({
      status: 'success',
      data: null,
    });
  } catch (error) {
    next(error);
  }
};
