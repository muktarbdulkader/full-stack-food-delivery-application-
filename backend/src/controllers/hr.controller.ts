import { Response, NextFunction } from 'express';
import { Employee } from '../models/Employee.model';
import { Attendance } from '../models/Attendance.model';
import { PayrollRun } from '../models/PayrollRun.model';
import { createError } from '../middlewares/error.middleware';
import {
  TenantScopedRequest,
  assertTenantRecord,
  getTenantFilter,
} from '../middlewares/tenant.middleware';

export const getEmployees = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { role, search } = req.query;
    const filter: Record<string, any> = { isActive: true, ...getTenantFilter(req, true) };
    if (role) filter.role = role;
    if (search) filter.name = { $regex: search, $options: 'i' };

    const employees = await Employee.find(filter).sort({ name: 1 }).lean();
    res.status(200).json({ status: 'success', data: { employees } });
  } catch (error) { next(error); }
};

export const createEmployee = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tenant = getTenantFilter(req, true);
    const count = await Employee.countDocuments({ organizationId: tenant.organizationId });
    const employeeCode = `EMP-${(count + 1).toString().padStart(3, '0')}`;
    const employee = await Employee.create({
      ...req.body,
      organizationId: tenant.organizationId,
      branchId: req.body.branchId || tenant.branchId,
      employeeCode,
    });
    res.status(201).json({ status: 'success', data: { employee } });
  } catch (error) { next(error); }
};

export const updateEmployee = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const existing = await Employee.findById(req.params.id);
    if (!existing) throw createError('Employee not found', 404);
    assertTenantRecord(req, existing.organizationId, 'Employee');

    const { organizationId: _ignored, ...payload } = req.body;
    const employee = await Employee.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true });
    res.status(200).json({ status: 'success', data: { employee } });
  } catch (error) { next(error); }
};

export const deleteEmployee = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const existing = await Employee.findById(req.params.id);
    if (!existing) throw createError('Employee not found', 404);
    assertTenantRecord(req, existing.organizationId, 'Employee');

    existing.isActive = false;
    await existing.save();
    res.status(200).json({ status: 'success', message: 'Employee deactivated' });
  } catch (error) { next(error); }
};

export const clockIn = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { employeeId, notes } = req.body;
    const employee = await Employee.findById(employeeId);
    if (!employee) throw createError('Employee not found', 404);
    assertTenantRecord(req, employee.organizationId, 'Employee');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const existing = await Attendance.findOne({ employee: employeeId, date: today });
    if (existing) {
      throw createError('Employee already clocked in today', 400);
    }

    const attendance = await Attendance.create({
      organizationId: employee.organizationId,
      branchId: employee.branchId,
      employee: employeeId,
      date: today,
      clockIn: new Date(),
      status: 'present',
      notes,
    });

    res.status(201).json({ status: 'success', message: 'Clocked in successfully', data: { attendance } });
  } catch (error) { next(error); }
};

export const clockOut = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { employeeId } = req.body;
    const employee = await Employee.findById(employeeId);
    if (!employee) throw createError('Employee not found', 404);
    assertTenantRecord(req, employee.organizationId, 'Employee');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const attendance = await Attendance.findOne({ employee: employeeId, date: today });
    if (!attendance) throw createError('No clock-in record found for today', 404);
    if (attendance.clockOut) throw createError('Already clocked out today', 400);

    const clockOutTime = new Date();
    const hours = (clockOutTime.getTime() - attendance.clockIn.getTime()) / (1000 * 60 * 60);

    attendance.clockOut = clockOutTime;
    attendance.totalHoursWorked = parseFloat(hours.toFixed(2));
    await attendance.save();

    res.status(200).json({ status: 'success', message: `Clocked out. Worked ${attendance.totalHoursWorked} hours`, data: { attendance } });
  } catch (error) { next(error); }
};

export const getAttendanceRecords = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { date } = req.query;
    const filter: Record<string, any> = { ...getTenantFilter(req, true) };
    if (date) {
      const d = new Date(date as string);
      d.setHours(0, 0, 0, 0);
      filter.date = d;
    }

    const records = await Attendance.find(filter)
      .populate('employee', 'name employeeCode role')
      .sort({ clockIn: -1 })
      .lean();

    res.status(200).json({ status: 'success', data: { records } });
  } catch (error) { next(error); }
};

export const generatePayroll = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { month } = req.body;
    if (!month) throw createError('Month is required (YYYY-MM)', 400);

    const tenant = getTenantFilter(req, true);
    const filter: Record<string, any> = { isActive: true, ...tenant };

    const employees = await Employee.find(filter).lean();
    if (employees.length === 0) throw createError('No active employees found to generate payroll', 400);

    const items = employees.map((emp) => {
      const baseSalary = emp.baseSalary || 0;
      const deductions = Math.round(baseSalary * 0.05);
      const netPay = baseSalary - deductions;
      return {
        employee: emp._id as any,
        employeeCode: emp.employeeCode,
        name: emp.name,
        baseSalary,
        bonus: 0,
        deductions,
        netPay,
        paymentStatus: 'pending' as const,
      };
    });

    const totalGross = items.reduce((s, i) => s + i.baseSalary, 0);
    const totalDeductions = items.reduce((s, i) => s + i.deductions, 0);
    const totalNet = items.reduce((s, i) => s + i.netPay, 0);

    const payroll = await PayrollRun.create({
      organizationId: tenant.organizationId,
      branchId: tenant.branchId,
      month,
      items,
      totalGross,
      totalDeductions,
      totalNet,
      status: 'draft',
    });

    res.status(201).json({ status: 'success', data: { payroll } });
  } catch (error) { next(error); }
};

export const getPayrollRuns = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const filter: Record<string, any> = { ...getTenantFilter(req, true) };
    const payrolls = await PayrollRun.find(filter).sort({ month: -1 }).lean();
    res.status(200).json({ status: 'success', data: { payrolls } });
  } catch (error) { next(error); }
};

export const markPayrollPaid = async (req: TenantScopedRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const payroll = await PayrollRun.findById(req.params.id);
    if (!payroll) throw createError('Payroll run not found', 404);
    assertTenantRecord(req, payroll.organizationId, 'Payroll');

    payroll.status = 'paid';
    payroll.items.forEach((item) => {
      item.paymentStatus = 'paid';
      item.paidAt = new Date();
    });
    await payroll.save();

    res.status(200).json({ status: 'success', message: 'Payroll marked as paid in full', data: { payroll } });
  } catch (error) { next(error); }
};
