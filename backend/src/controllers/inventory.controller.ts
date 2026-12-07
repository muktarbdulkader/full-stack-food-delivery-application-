import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Ingredient } from '../models/Ingredient.model';
import { StockMovement } from '../models/StockMovement.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

export const getIngredients = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { category, lowStock, search } = req.query;
    const filter: Record<string, any> = { isActive: true, ...getTenantFilter(req, true) };
    if (category) filter.category = category;
    if (search) filter.name = { $regex: search, $options: 'i' };

    const ingredients = await Ingredient.find(filter)
      .populate('supplierId', 'name phone')
      .sort({ name: 1 })
      .lean();

    const result = lowStock === 'true'
      ? ingredients.filter((i) => i.currentStock <= i.minimumStock)
      : ingredients;

    res.status(200).json({ status: 'success', data: { ingredients: result, total: result.length } });
  } catch (error) { next(error); }
};

export const getIngredient = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ingredient = await Ingredient.findById(req.params.id).populate('supplierId', 'name phone email');
    if (!ingredient) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, ingredient.organizationId, 'Ingredient');
    res.status(200).json({ status: 'success', data: { ingredient } });
  } catch (error) { next(error); }
};

export const createIngredient = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const data = {
      ...req.body,
      organizationId: tenant.organizationId,
      branchId: req.body.branchId || tenant.branchId,
    };

    const ingredient = await Ingredient.create(data);

    if (ingredient.currentStock > 0) {
      await StockMovement.create({
        organizationId: ingredient.organizationId,
        branchId: ingredient.branchId,
        ingredient: ingredient._id,
        movementType: 'opening_stock',
        quantity: ingredient.currentStock,
        unitCost: ingredient.unitCost,
        totalCost: ingredient.currentStock * ingredient.unitCost,
        stockBefore: 0,
        stockAfter: ingredient.currentStock,
        note: 'Opening stock entry',
      });
    }

    res.status(201).json({ status: 'success', data: { ingredient } });
  } catch (error) { next(error); }
};

export const updateIngredient = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const existing = await Ingredient.findById(req.params.id);
    if (!existing) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, existing.organizationId, 'Ingredient');

    const { organizationId: _ignored, ...payload } = req.body;
    const ingredient = await Ingredient.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true });
    res.status(200).json({ status: 'success', data: { ingredient } });
  } catch (error) { next(error); }
};

export const deleteIngredient = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const existing = await Ingredient.findById(req.params.id);
    if (!existing) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, existing.organizationId, 'Ingredient');

    existing.isActive = false;
    await existing.save();
    res.status(200).json({ status: 'success', message: 'Ingredient deactivated' });
  } catch (error) { next(error); }
};

export const stockIn = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { quantity, unitCost, note, purchaseOrderId, batchNumber, expiryDate } = req.body;
    if (!quantity || quantity <= 0) throw createError('Quantity must be positive', 400);

    const ingredient = await Ingredient.findById(req.params.id).session(session);
    if (!ingredient) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, ingredient.organizationId, 'Ingredient');

    const stockBefore = ingredient.currentStock;
    ingredient.currentStock += quantity;
    if (unitCost) ingredient.unitCost = unitCost;
    if (batchNumber) ingredient.batchNumber = batchNumber;
    if (expiryDate) ingredient.expiryDate = new Date(expiryDate);
    await ingredient.save({ session });

    await StockMovement.create([{
      organizationId: ingredient.organizationId,
      branchId: ingredient.branchId,
      ingredient: ingredient._id,
      movementType: 'stock_in',
      quantity,
      unitCost: unitCost ?? ingredient.unitCost,
      totalCost: quantity * (unitCost ?? ingredient.unitCost),
      stockBefore,
      stockAfter: ingredient.currentStock,
      purchaseOrderId,
      performedBy: req.user?._id,
      note: note || 'Stock received',
    }], { session });

    await session.commitTransaction();
    res.status(200).json({ status: 'success', message: `Stock updated: ${stockBefore} → ${ingredient.currentStock} ${ingredient.unit}`, data: { ingredient } });
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
};

export const stockOut = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { quantity, movementType = 'stock_out', note } = req.body;
    if (!quantity || quantity <= 0) throw createError('Quantity must be positive', 400);

    const ingredient = await Ingredient.findById(req.params.id).session(session);
    if (!ingredient) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, ingredient.organizationId, 'Ingredient');
    if (ingredient.currentStock < quantity) throw createError(`Insufficient stock. Available: ${ingredient.currentStock} ${ingredient.unit}`, 400);

    const stockBefore = ingredient.currentStock;
    ingredient.currentStock -= quantity;
    await ingredient.save({ session });

    await StockMovement.create([{
      organizationId: ingredient.organizationId,
      branchId: ingredient.branchId,
      ingredient: ingredient._id,
      movementType,
      quantity: -quantity,
      unitCost: ingredient.unitCost,
      totalCost: quantity * ingredient.unitCost,
      stockBefore,
      stockAfter: ingredient.currentStock,
      performedBy: req.user?._id,
      note,
    }], { session });

    await session.commitTransaction();
    res.status(200).json({ status: 'success', message: `Stock reduced: ${stockBefore} → ${ingredient.currentStock} ${ingredient.unit}`, data: { ingredient } });
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
};

export const adjustStock = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { newQuantity, note } = req.body;
    if (newQuantity === undefined || newQuantity < 0) throw createError('New quantity must be >= 0', 400);

    const ingredient = await Ingredient.findById(req.params.id).session(session);
    if (!ingredient) throw createError('Ingredient not found', 404);
    assertTenantRecord(req, ingredient.organizationId, 'Ingredient');

    const stockBefore = ingredient.currentStock;
    const diff = newQuantity - stockBefore;
    ingredient.currentStock = newQuantity;
    await ingredient.save({ session });

    await StockMovement.create([{
      organizationId: ingredient.organizationId,
      branchId: ingredient.branchId,
      ingredient: ingredient._id,
      movementType: 'adjustment',
      quantity: diff,
      unitCost: ingredient.unitCost,
      totalCost: Math.abs(diff) * ingredient.unitCost,
      stockBefore,
      stockAfter: newQuantity,
      performedBy: req.user?._id,
      note: note || `Manual adjustment: ${stockBefore} → ${newQuantity}`,
    }], { session });

    await session.commitTransaction();
    res.status(200).json({ status: 'success', message: `Stock adjusted to ${newQuantity} ${ingredient.unit}`, data: { ingredient } });
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
};

export const getStockMovements = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { ingredientId, movementType, page = '1', limit = '30' } = req.query;
    const filter: Record<string, any> = { ...getTenantFilter(req, true) };
    if (ingredientId) filter.ingredient = ingredientId;
    if (movementType) filter.movementType = movementType;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [movements, total] = await Promise.all([
      StockMovement.find(filter)
        .populate('ingredient', 'name unit')
        .populate('performedBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit as string))
        .lean(),
      StockMovement.countDocuments(filter),
    ]);

    res.status(200).json({ status: 'success', data: { movements, pagination: { total, page: parseInt(page as string), pages: Math.ceil(total / parseInt(limit as string)) } } });
  } catch (error) { next(error); }
};

export const getInventoryStats = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const filter: Record<string, any> = { isActive: true, ...getTenantFilter(req, true) };

    const all = await Ingredient.find(filter).lean();
    const totalItems = all.length;
    const lowStock = all.filter((i) => i.currentStock <= i.minimumStock).length;
    const outOfStock = all.filter((i) => i.currentStock === 0).length;
    const totalValue = all.reduce((sum, i) => sum + i.currentStock * i.unitCost, 0);
    const expiringSoon = all.filter((i) => {
      if (!i.expiryDate) return false;
      const daysLeft = (new Date(i.expiryDate).getTime() - Date.now()) / 86400000;
      return daysLeft >= 0 && daysLeft <= 7;
    }).length;

    res.status(200).json({ status: 'success', data: { stats: { totalItems, lowStock, outOfStock, totalValue, expiringSoon } } });
  } catch (error) { next(error); }
};
