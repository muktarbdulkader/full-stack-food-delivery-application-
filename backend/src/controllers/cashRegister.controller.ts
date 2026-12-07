import { Response, NextFunction } from 'express';
import { CashRegister } from '../models/CashRegister.model';
import { createError } from '../middlewares/error.middleware';
import { AuditLog } from '../models/AuditLog.model';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

const computeExpectedDrawerBalance = (reg: any): number => {
  const movements = reg.cashMovements || [];
  const cashIn = movements
    .filter((m: any) => m.type === 'cash_in')
    .reduce((s: number, m: any) => s + (m.amount || 0), 0);
  const cashOut = movements
    .filter((m: any) => m.type === 'cash_out')
    .reduce((s: number, m: any) => s + (m.amount || 0), 0);

  return parseFloat(
    (
      (reg.openingBalance || 0) +
      (reg.totalCashSales || 0) +
      cashIn -
      (reg.totalRefunds || 0) -
      cashOut
    ).toFixed(2)
  );
};

export const getActiveRegister = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const register = await CashRegister.findOne({
      cashierId: req.user!._id,
      ...tenant,
      status: 'open',
    }).sort({ openedAt: -1 });

    if (register) {
      register.expectedClosingBalance = computeExpectedDrawerBalance(register);
    }

    res.json({ success: true, register });
  } catch (error) {
    next(error);
  }
};

export const openRegister = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const cashierId = req.user!._id;
    const { openingBalance } = req.body;
    const tenant = getTenantFilter(req, true);

    if (openingBalance === undefined || Number(openingBalance) < 0) {
      throw createError('Valid opening balance required', 400);
    }

    const existing = await CashRegister.findOne({
      cashierId,
      organizationId: tenant.organizationId,
      status: 'open',
    });
    if (existing) {
      throw createError('You already have an open cash register session', 400);
    }

    const register = await CashRegister.create({
      cashierId,
      cashierName: req.user!.name,
      branchId: tenant.branchId,
      organizationId: tenant.organizationId,
      openingBalance: Number(openingBalance),
      expectedClosingBalance: Number(openingBalance),
      status: 'open',
      openedAt: new Date(),
    });

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: tenant.organizationId,
      branchId: tenant.branchId,
      action: 'CASH_REGISTER_OPENED',
      entityType: 'CashRegister',
      entityId: register._id.toString(),
      details: { openingBalance: Number(openingBalance) },
    });

    res.status(201).json({ success: true, register });
  } catch (error) {
    next(error);
  }
};

export const recordCashMovement = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { type, amount, reason } = req.body;

    if (!['cash_in', 'cash_out'].includes(type)) {
      throw createError('Movement type must be cash_in or cash_out', 400);
    }
    if (!amount || Number(amount) <= 0 || !reason) {
      throw createError('Positive amount and reason are required', 400);
    }

    const register = await CashRegister.findById(id);
    if (!register) throw createError('Register session not found', 404);
    assertTenantRecord(req, register.organizationId, 'CashRegister');

    if (register.status !== 'open') {
      throw createError('Cannot record cash movement on a closed register', 400);
    }

    register.cashMovements = register.cashMovements || [];
    register.cashMovements.push({
      type,
      amount: Number(amount),
      reason: String(reason).trim(),
      recordedBy: req.user!._id,
      recordedAt: new Date(),
    });
    register.expectedClosingBalance = computeExpectedDrawerBalance(register);
    await register.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: register.organizationId,
      branchId: register.branchId,
      action: type === 'cash_in' ? 'CASH_DRAWER_IN' : 'CASH_DRAWER_OUT',
      entityType: 'CashRegister',
      entityId: register._id.toString(),
      details: { amount: Number(amount), reason },
    });

    res.json({ success: true, register });
  } catch (error) {
    next(error);
  }
};

export const closeRegister = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id } = req.params;
    const { closingBalance, discrepancyNote } = req.body;

    if (closingBalance === undefined || Number(closingBalance) < 0) {
      throw createError('Counted closing cash balance is required', 400);
    }

    const register = await CashRegister.findById(id);
    if (!register) throw createError('Register session not found', 404);
    assertTenantRecord(req, register.organizationId, 'CashRegister');

    if (register.status === 'closed') throw createError('Register session already closed', 400);

    const expected = computeExpectedDrawerBalance(register);
    const counted = Number(closingBalance);
    const difference = parseFloat((counted - expected).toFixed(2));

    register.closingBalance = counted;
    register.expectedClosingBalance = expected;
    register.cashDifference = difference;
    register.discrepancyNote = discrepancyNote;
    register.status = 'closed';
    register.closedAt = new Date();

    await register.save();

    await AuditLog.create({
      userId: req.user!._id,
      userName: req.user!.name,
      userRole: req.user!.role,
      organizationId: register.organizationId,
      branchId: register.branchId,
      action: 'CASH_REGISTER_CLOSED',
      entityType: 'CashRegister',
      entityId: register._id.toString(),
      details: {
        openingBalance: register.openingBalance,
        closingBalance: counted,
        expected,
        difference,
      },
    });

    res.json({
      success: true,
      message: 'Cash register closed and reconciled',
      register,
    });
  } catch (error) {
    next(error);
  }
};

export const getRegisterHistory = async (
  req: TenantScopedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { limit = '30' } = req.query;
    const query: Record<string, any> = {
      ...getTenantFilter(req, true),
    };

    const registers = await CashRegister.find(query)
      .sort({ createdAt: -1 })
      .limit(parseInt(limit as string, 10));

    res.json({ success: true, registers });
  } catch (error) {
    next(error);
  }
};
