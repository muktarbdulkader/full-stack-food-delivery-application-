import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Order } from '../models/Order.model';
import { User } from '../models/User.model';
import { TableSession } from '../models/TableSession.model';
import { AuditLog } from '../models/AuditLog.model';
import { processPayment, mpesaEthiopiaService, telebirrService } from '../services/payment.service';
import { createError } from '../middlewares/error.middleware';
import { sendOrderConfirmation } from '../utils/email';
import { AuthRequest } from '../middlewares/auth.middleware';
import { emitPaymentReceived } from '../services/socket.service';

const verifyCallbackSignature = (req: Request): boolean => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) {
    // Allow local dev/sandbox when webhook secret isn't explicitly provisioned, reject in production
    return process.env.NODE_ENV !== 'production';
  }
  const sig = req.headers['x-webhook-signature'] as string;
  if (!sig) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(req.body))
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
};

const applyVerifiedCallbackSettlement = async (
  order: any,
  method: 'mpesa' | 'telebirr' | 'cbebirr',
  transactionId: string,
  paidAmount?: number
): Promise<{ duplicate: boolean }> => {
  // Idempotency guard: prevent duplicate transaction processing
  const existingTx = (order.payment?.payments || []).some(
    (p: any) => p.transactionId && p.transactionId === transactionId && p.status === 'paid'
  );
  if (order.payment?.status === 'paid' || existingTx) {
    return { duplicate: true };
  }

  // Verify amount if provider reported it
  if (paidAmount !== undefined && Number(paidAmount) + 0.01 < Number(order.totalAmount)) {
    throw createError(
      `Callback amount mismatch: expected ${order.totalAmount}, received ${paidAmount}`,
      400
    );
  }

  const settledAmount = Number(order.totalAmount);
  order.payment = order.payment || { method, status: 'paid', payments: [] };
  order.payment.method = method;
  order.payment.status = 'paid';
  order.payment.transactionId = transactionId;
  order.payment.paidAt = new Date();
  order.payment.paidAmount = settledAmount;
  order.payment.balanceDue = 0;
  order.payment.payments = [
    ...(order.payment.payments || []),
    {
      amount: settledAmount,
      method,
      transactionId,
      paidAt: new Date(),
      status: 'paid',
    },
  ];
  if (order.status === 'pending') {
    order.status = 'confirmed';
  }
  await order.save();

  if (order.tableSessionId) {
    const session = await TableSession.findById(order.tableSessionId);
    if (session) {
      session.paidAmount = parseFloat(((session.paidAmount || 0) + settledAmount).toFixed(2));
      session.balanceDue = Math.max(0, parseFloat((session.totalAmount - session.paidAmount).toFixed(2)));
      session.paymentStatus = session.balanceDue <= 0 ? 'paid' : 'partially_paid';
      await session.save();
    }
  }

  await AuditLog.create({
    organizationId: order.organizationId,
    branchId: order.branchId,
    action: 'DIGITAL_PAYMENT_VERIFIED',
    entityType: 'Order',
    entityId: order._id.toString(),
    details: { method, transactionId, amount: settledAmount },
  });

  if (order.branchId) {
    emitPaymentReceived(order.branchId.toString(), {
      orderId: order._id,
      orderNumber: order.orderNumber,
      amount: settledAmount,
      method,
    });
  }

  return { duplicate: false };
};

export const initiatePayment = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId, method, phone } = req.body;

    const order = await Order.findById(orderId);
    if (!order) throw createError('Order not found', 404);

    // Ownership/Tenant authorization check
    const isOwner = order.user && order.user.toString() === req.user!._id.toString();
    const isSameOrgStaff =
      req.user!.role !== 'user' &&
      (req.user!.role === 'super_admin' ||
        order.organizationId?.toString() === req.user!.organizationId?.toString());

    if (!isOwner && !isSameOrgStaff) {
      throw createError('Not authorized to initiate payment for this order', 403);
    }

    if (order.payment?.status === 'paid') {
      throw createError('Order is already paid', 400);
    }

    const rawPhone = String(phone || order.phone || '0911000000');
    let formattedPhone = rawPhone;
    if (rawPhone.startsWith('0')) {
      formattedPhone = `251${rawPhone.substring(1)}`;
    } else if (!rawPhone.startsWith('251') && !rawPhone.startsWith('+251')) {
      formattedPhone = `251${rawPhone}`;
    }

    const result = await processPayment(method, formattedPhone, order.totalAmount, orderId);

    if (result.success) {
      order.payment = {
        ...(order.payment || {}),
        method,
        status: 'pending',
        transactionId: result.transactionId,
        balanceDue: order.totalAmount - (order.payment?.paidAmount || 0),
      };
      await order.save();
    }

    res.status(200).json({
      status: result.success ? 'success' : 'error',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const mpesaCallback = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    if (!verifyCallbackSignature(req)) {
      res.status(401).json({ resultCode: '1', resultDesc: 'Invalid callback signature' });
      return;
    }

    const { transactionId, resultCode, reference, amount } = req.body;
    if (!transactionId && !reference) {
      res.status(400).json({ resultCode: '1', resultDesc: 'Missing transaction reference' });
      return;
    }

    const orClauses: any[] = [];
    if (transactionId) orClauses.push({ 'payment.transactionId': transactionId });
    if (reference && mongoose.Types.ObjectId.isValid(String(reference))) {
      orClauses.push({ _id: reference });
    }

    const order = orClauses.length > 0 ? await Order.findOne({ $or: orClauses }) : null;

    if (order) {
      if (resultCode === '0' || resultCode === 'INS-0') {
        const txId = String(transactionId || `MPESA-${order._id}`);
        const { duplicate } = await applyVerifiedCallbackSettlement(
          order,
          'mpesa',
          txId,
          amount !== undefined ? Number(amount) : undefined
        );
        if (!duplicate) {
          const user = await User.findById(order.user);
          if (user?.email) {
            sendOrderConfirmation(user.email, order._id.toString(), order.totalAmount);
          }
        }
      } else {
        order.payment.status = 'failed';
        await order.save();
      }
    }

    res.status(200).json({ resultCode: '0', resultDesc: 'Accepted' });
  } catch (error: any) {
    console.error('M-Pesa callback error:', error?.message || error);
    res.status(error?.statusCode || 200).json({ resultCode: '1', resultDesc: error?.message || 'Error' });
  }
};

export const telebirrCallback = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    if (!verifyCallbackSignature(req)) {
      res.status(401).json({ code: '1', msg: 'Invalid callback signature' });
      return;
    }

    const rawOrderRef = req.body.outTradeNo || req.body.merch_order_id;
    const rawTradeStatus = String(req.body.tradeStatus || req.body.trade_status || '');
    const rawTradeNo = req.body.tradeNo || req.body.trans_id || req.body.payment_order_id;
    const rawAmount = req.body.totalAmount ?? req.body.total_amount;

    const tbOrClauses: any[] = [];
    if (rawOrderRef) {
      tbOrClauses.push({ 'payment.transactionId': rawOrderRef });
      if (mongoose.Types.ObjectId.isValid(String(rawOrderRef))) {
        tbOrClauses.push({ _id: rawOrderRef });
      }
    }
    const order = tbOrClauses.length > 0 ? await Order.findOne({ $or: tbOrClauses }) : null;

    if (order) {
      if (['SUCCESS', 'TRADE_SUCCESS', 'PAY_SUCCESS', 'Completed'].includes(rawTradeStatus)) {
        const txId = String(rawTradeNo || rawOrderRef);
        const { duplicate } = await applyVerifiedCallbackSettlement(
          order,
          'telebirr',
          txId,
          rawAmount !== undefined ? Number(rawAmount) : undefined
        );
        if (!duplicate) {
          const user = await User.findById(order.user);
          if (user?.email) {
            sendOrderConfirmation(user.email, order._id.toString(), order.totalAmount);
          }
        }
      } else {
        order.payment.status = 'failed';
        await order.save();
      }
    }

    res.status(200).json({ code: '0', msg: 'success' });
  } catch (error: any) {
    console.error('Telebirr callback error:', error?.message || error);
    res.status(error?.statusCode || 200).json({ code: '1', msg: error?.message || 'error' });
  }
};

export const cbeBirrCallback = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    if (!verifyCallbackSignature(req)) {
      res.status(401).json({ status: 'ERROR', message: 'Invalid signature' });
      return;
    }

    const { referenceId, status, transactionId, amount } = req.body;
    const cbeOrClauses: any[] = [];
    if (referenceId) {
      cbeOrClauses.push({ 'payment.transactionId': referenceId });
      if (mongoose.Types.ObjectId.isValid(String(referenceId))) {
        cbeOrClauses.push({ _id: referenceId });
      }
    }
    const order = cbeOrClauses.length > 0 ? await Order.findOne({ $or: cbeOrClauses }) : null;

    if (order) {
      if (status === 'SUCCESS') {
        const txId = String(transactionId || referenceId);
        const { duplicate } = await applyVerifiedCallbackSettlement(
          order,
          'cbebirr',
          txId,
          amount !== undefined ? Number(amount) : undefined
        );
        if (!duplicate) {
          const user = await User.findById(order.user);
          if (user?.email) {
            sendOrderConfirmation(user.email, order._id.toString(), order.totalAmount);
          }
        }
      } else {
        order.payment.status = 'failed';
        await order.save();
      }
    }

    res.status(200).json({ status: 'OK' });
  } catch (error: any) {
    console.error('CBE Birr callback error:', error?.message || error);
    res.status(error?.statusCode || 200).json({ status: 'ERROR', message: error?.message });
  }
};

export const checkPaymentStatus = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { orderId } = req.params;

    const order = await Order.findById(orderId);
    if (!order) throw createError('Order not found', 404);

    if (order.payment.status === 'pending' && order.payment.transactionId) {
      if (order.payment.method === 'mpesa') {
        const result = await mpesaEthiopiaService.queryTransaction(order.payment.transactionId);
        if (result.status === 'paid') {
          await applyVerifiedCallbackSettlement(order, 'mpesa', order.payment.transactionId);
        }
      } else if (order.payment.method === 'telebirr') {
        const result = await telebirrService.verifyPayment(order.payment.transactionId);
        if (result.status === 'paid') {
          await applyVerifiedCallbackSettlement(
            order,
            'telebirr',
            order.payment.transactionId,
            result.amount
          );
        }
      }
    }

    res.status(200).json({
      status: 'success',
      data: {
        paymentStatus: order.payment.status,
        orderStatus: order.status,
        method: order.payment.method,
        paidAmount: order.payment.paidAmount || 0,
        balanceDue: order.payment.balanceDue ?? (order.payment.status === 'paid' ? 0 : order.totalAmount),
      },
    });
  } catch (error) {
    next(error);
  }
};
