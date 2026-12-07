import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Account } from '../models/Account.model';
import { JournalEntry } from '../models/JournalEntry.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

export const initChartOfAccounts = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const organizationId = tenant.organizationId;
    const branchId = req.body.branchId || tenant.branchId;

    const defaultAccounts = [
      { code: '1010', name: 'Cash on Hand', category: 'asset' },
      { code: '1020', name: 'Bank Account (Telebirr/CBE)', category: 'asset' },
      { code: '1030', name: 'Raw Material Inventory Asset', category: 'asset' },
      { code: '2010', name: 'Accounts Payable (Vendors)', category: 'liability' },
      { code: '2020', name: 'Accrued Payroll & Benefits', category: 'liability' },
      { code: '3010', name: 'Owner Equity & Retained Earnings', category: 'equity' },
      { code: '4010', name: 'Food & Beverage Dine-In Revenue', category: 'revenue' },
      { code: '4020', name: 'Online Delivery Sales Revenue', category: 'revenue' },
      { code: '5010', name: 'Cost of Goods Sold (Ingredients)', category: 'expense' },
      { code: '5020', name: 'Staff Salaries & Wages', category: 'expense' },
      { code: '5030', name: 'Kitchen & Operating Utilities', category: 'expense' },
    ];

    const created = [];
    for (const acc of defaultAccounts) {
      const exists = await Account.findOne({ code: acc.code, organizationId, branchId: branchId || undefined });
      if (!exists) {
        const doc = await Account.create({
          ...acc,
          organizationId,
          branchId,
          isSystemAccount: true,
        });
        created.push(doc);
      }
    }

    res.status(200).json({ status: 'success', message: `Initialized ${created.length} accounts`, data: { created } });
  } catch (error) { next(error); }
};

export const getAccounts = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { category } = req.query;
    const filter: Record<string, any> = { isActive: true, ...getTenantFilter(req, true) };
    if (category) filter.category = category;

    const accounts = await Account.find(filter).sort({ code: 1 }).lean();
    res.status(200).json({ status: 'success', data: { accounts } });
  } catch (error) { next(error); }
};

export const createAccount = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const account = await Account.create({
      ...req.body,
      organizationId: tenant.organizationId,
      branchId: req.body.branchId || tenant.branchId,
    });
    res.status(201).json({ status: 'success', data: { account } });
  } catch (error) { next(error); }
};

export const createJournalEntry = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { lines, notes, referenceType, referenceId } = req.body;
    const tenant = getTenantFilter(req, true);

    if (!lines || lines.length < 2) {
      throw createError('A journal entry requires at least 2 account lines', 400);
    }

    const totalDebit = lines.reduce((s: number, l: any) => s + (Number(l.debit) || 0), 0);
    const totalCredit = lines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);

    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      throw createError(`Double-entry imbalance: Debit (${totalDebit}) must equal Credit (${totalCredit})`, 400);
    }

    const entryNumber = `JE-${Date.now().toString(36).toUpperCase()}`;

    for (const line of lines) {
      const acc = await Account.findById(line.account).session(session);
      if (!acc) throw createError(`Account not found: ${line.account}`, 404);
      assertTenantRecord(req, acc.organizationId, 'Account');

      line.accountCode = acc.code;
      line.accountName = acc.name;

      if (['asset', 'expense'].includes(acc.category)) {
        acc.balance += (Number(line.debit) || 0) - (Number(line.credit) || 0);
      } else {
        acc.balance += (Number(line.credit) || 0) - (Number(line.debit) || 0);
      }
      await acc.save({ session });
    }

    const entry = await JournalEntry.create(
      [
        {
          entryNumber,
          organizationId: tenant.organizationId,
          branchId: tenant.branchId,
          lines,
          totalDebit,
          totalCredit,
          notes,
          referenceType,
          referenceId,
          createdBy: req.user?._id,
        },
      ],
      { session }
    );

    await session.commitTransaction();
    res.status(201).json({ status: 'success', data: { entry: entry[0] } });
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
};

export const getJournalEntries = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { page = '1', limit = '30' } = req.query;
    const filter: Record<string, any> = { ...getTenantFilter(req, true) };

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const [entries, total] = await Promise.all([
      JournalEntry.find(filter)
        .sort({ date: -1 })
        .skip(skip)
        .limit(parseInt(limit as string))
        .lean(),
      JournalEntry.countDocuments(filter),
    ]);

    res.status(200).json({ status: 'success', data: { entries, pagination: { total, page: parseInt(page as string), pages: Math.ceil(total / parseInt(limit as string)) } } });
  } catch (error) { next(error); }
};

export const getProfitAndLoss = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const filter: Record<string, any> = { isActive: true, ...getTenantFilter(req, true) };

    const [revenueAccounts, expenseAccounts] = await Promise.all([
      Account.find({ ...filter, category: 'revenue' }).lean(),
      Account.find({ ...filter, category: 'expense' }).lean(),
    ]);

    const totalRevenue = revenueAccounts.reduce((s, a) => s + (a.balance || 0), 0);
    const totalExpenses = expenseAccounts.reduce((s, a) => s + (a.balance || 0), 0);
    const netIncome = totalRevenue - totalExpenses;

    res.status(200).json({
      status: 'success',
      data: {
        statement: {
          revenues: revenueAccounts,
          totalRevenue,
          expenses: expenseAccounts,
          totalExpenses,
          netIncome,
        },
      },
    });
  } catch (error) { next(error); }
};
