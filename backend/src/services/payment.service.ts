import axios from 'axios';
import crypto from 'crypto';
import { env } from '../config/env';

let MPesaClass: any = null;
try {
  const sdk = require('@safaricom-et/mpesa-node-js-sdk');
  MPesaClass = sdk.MPesa;
} catch {
  console.warn('⚠️ @safaricom-et/mpesa-node-js-sdk not installed; using sandbox fallback');
}

const isPlaceholder = (val?: string): boolean => {
  if (!val) return true;
  const v = val.trim();
  return v === '' || v.startsWith('your_') || v.includes('example');
};

const getMpesaInstance = () => {
  if (!MPesaClass || isPlaceholder(env.mpesaApiKey) || isPlaceholder(env.mpesaPublicKey)) {
    return null;
  }
  return MPesaClass.getInstance({
    environment: env.nodeEnv === 'production' ? 'production' : 'sandbox',
    apiKey: env.mpesaApiKey,
    secretKey: env.mpesaPublicKey,
  });
};

const formatEthiopianMsisdn = (phone: string): string => {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (digits.startsWith('0')) return `251${digits.substring(1)}`;
  if (!digits.startsWith('251')) return `251${digits}`;
  return digits;
};

// M-Pesa Ethiopia Service
export const mpesaEthiopiaService = {
  async initiateC2B(
    phone: string,
    amount: number,
    orderId: string
  ): Promise<{
    success: boolean;
    transactionId?: string;
    simulated?: boolean;
    message: string;
  }> {
    const formattedPhone = formatEthiopianMsisdn(phone);
    const mpesa = getMpesaInstance();

    if (!mpesa) {
      const txId = `MPESA-SIM-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      console.log(`💳 [M-Pesa Simulated] STK Push to ${formattedPhone} | Amount: ${amount} ETB | Order: ${orderId} | Tx: ${txId}`);
      return {
        success: true,
        simulated: true,
        transactionId: txId,
        message: 'M-Pesa STK Push initiated (development sandbox simulation). Confirm via callback or cashier.',
      };
    }

    try {
      const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
      const shortCode = env.mpesaServiceProviderCode || '174379';
      const password = Buffer.from(`${shortCode}${env.mpesaPublicKey}${timestamp}`).toString('base64');
      const phoneNum = Number(formattedPhone);

      const result = await mpesa.stkPush({
        MerchantRequestID: `FH-${orderId.slice(-8)}-${Date.now()}`,
        BusinessShortCode: shortCode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: Math.ceil(amount),
        PartyA: phoneNum,
        PartyB: Number(shortCode) || 174379,
        PhoneNumber: phoneNum,
        CallBackURL: `${env.baseUrl}/api/payments/mpesa/callback`,
        AccountReference: `FoodHub-${orderId.slice(-8)}`,
        TransactionDesc: `FoodHub Order ${orderId.slice(-8)}`,
        ReferenceData: [{ Key: 'OrderId', Value: orderId }],
      });

      const ok = typeof result?.isSuccess === 'function' ? result.isSuccess() : result?.ResponseCode === '0';
      return {
        success: Boolean(ok),
        transactionId: result?.CheckoutRequestID || result?.MerchantRequestID,
        message: result?.CustomerMessage || result?.ResponseDescription || 'M-Pesa STK push sent',
      };
    } catch (error: any) {
      console.error('M-Pesa STK Push Error:', error?.message || error);
      return {
        success: false,
        message: error?.message || 'M-Pesa payment initiation failed',
      };
    }
  },

  async queryTransaction(_transactionId: string): Promise<{
    status: 'pending' | 'paid' | 'failed';
    message: string;
  }> {
    // Provider query depends on async callback settlement unless external status API is configured
    return { status: 'pending', message: 'Awaiting M-Pesa confirmation callback' };
  },

  async initiateB2C(
    phone: string,
    amount: number,
    reference: string
  ): Promise<{
    success: boolean;
    transactionId?: string;
    simulated?: boolean;
    message: string;
  }> {
    const formattedPhone = formatEthiopianMsisdn(phone);
    const mpesa = getMpesaInstance();

    if (!mpesa) {
      const txId = `MPESA-REFUND-SIM-${Date.now()}`;
      return {
        success: true,
        simulated: true,
        transactionId: txId,
        message: 'M-Pesa B2C refund queued (development sandbox simulation)',
      };
    }

    try {
      const result = await mpesa.b2cPayment({
        InitiatorName: 'FoodHubAdmin',
        SecurityCredential: env.mpesaPublicKey,
        CommandID: 'BusinessPayment',
        Amount: Math.ceil(amount),
        PartyA: Number(env.mpesaServiceProviderCode) || 174379,
        PartyB: formattedPhone,
        Remarks: `Refund ${reference}`,
        QueueTimeOutURL: `${env.baseUrl}/api/payments/mpesa/callback`,
        ResultURL: `${env.baseUrl}/api/payments/mpesa/callback`,
        Occassion: `Refund-${reference}`,
      });

      const ok = typeof result?.isSuccess === 'function' ? result.isSuccess() : result?.ResponseCode === '0';
      return {
        success: Boolean(ok),
        transactionId: result?.ConversationID || result?.OriginatorConversationID,
        message: result?.ResponseDescription || 'Refund initiated',
      };
    } catch (error: any) {
      return { success: false, message: error?.message || 'Refund failed' };
    }
  },
};

// Telebirr Service (Ethiopia)
export const telebirrService = {
  async initiatePayment(
    _phone: string,
    amount: number,
    orderId: string
  ): Promise<{
    success: boolean;
    outTradeNo?: string;
    toPayUrl?: string;
    simulated?: boolean;
    message: string;
  }> {
    if (isPlaceholder(env.telebirrAppId) || isPlaceholder(env.telebirrAppKey)) {
      const outTradeNo = `TB-SIM-${orderId.slice(-6)}-${Date.now()}`;
      return {
        success: true,
        simulated: true,
        outTradeNo,
        message: 'Telebirr payment initiated (development sandbox simulation)',
      };
    }

    try {
      const timestamp = Date.now().toString();
      const nonce = Math.random().toString(36).substring(7);

      const payload = {
        appId: env.telebirrAppId,
        appKey: env.telebirrAppKey,
        nonce,
        notifyUrl: `${env.baseUrl}/api/payments/telebirr/callback`,
        outTradeNo: orderId,
        receiveName: 'FoodHub',
        returnUrl: `${env.frontendUrl}/orders`,
        shortCode: env.telebirrShortCode,
        subject: `FoodHub Order ${orderId.slice(-8)}`,
        timeoutExpress: '30',
        timestamp,
        totalAmount: amount.toFixed(2),
      };

      const response = await axios.post(
        env.telebirrApiUrl || 'https://api.ethiotelecom.et/payment/initiate',
        payload,
        { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
      );

      if (response.data.code === '0') {
        return {
          success: true,
          outTradeNo: response.data.data?.outTradeNo || orderId,
          toPayUrl: response.data.data?.toPayUrl,
          message: 'Redirecting to Telebirr',
        };
      }

      return { success: false, message: response.data.msg || 'Payment failed' };
    } catch (error: any) {
      console.error('Telebirr Error:', error?.message || error);
      return { success: false, message: 'Telebirr service unavailable' };
    }
  },

  async verifyPayment(outTradeNo: string): Promise<{
    status: 'pending' | 'paid' | 'failed';
    amount?: number;
  }> {
    if (isPlaceholder(env.telebirrAppId)) {
      return { status: 'pending' };
    }
    try {
      const response = await axios.post(
        env.telebirrApiUrl || 'https://api.ethiotelecom.et/payment/query',
        { appId: env.telebirrAppId, outTradeNo },
        { timeout: 8000 }
      );

      if (response.data.tradeStatus === 'SUCCESS') {
        return { status: 'paid', amount: Number(response.data.totalAmount) };
      }
      return { status: 'pending' };
    } catch {
      return { status: 'pending' };
    }
  },
};

// CBE Birr Service (Commercial Bank of Ethiopia)
export const cbeBirrService = {
  async initiatePayment(
    phone: string,
    amount: number,
    orderId: string
  ): Promise<{
    success: boolean;
    referenceId?: string;
    simulated?: boolean;
    message: string;
  }> {
    if (isPlaceholder(env.cbeBirrMerchantId) || isPlaceholder(env.cbeBirrApiKey)) {
      return {
        success: true,
        simulated: true,
        referenceId: `CBE-SIM-${orderId.slice(-6)}-${Date.now()}`,
        message: 'CBE Birr payment initiated (development sandbox simulation)',
      };
    }

    try {
      const response = await axios.post(
        env.cbeBirrApiUrl || 'https://api.cbe.com.et/payment/initiate',
        {
          merchantId: env.cbeBirrMerchantId,
          amount: amount.toFixed(2),
          phone,
          reference: orderId,
          callbackUrl: `${env.baseUrl}/api/payments/cbebirr/callback`,
        },
        {
          headers: {
            Authorization: `Bearer ${env.cbeBirrApiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 10000,
        }
      );

      return {
        success: response.data.status === 'SUCCESS',
        referenceId: response.data.referenceId,
        message: response.data.message || 'Payment initiated',
      };
    } catch {
      return { success: false, message: 'CBE Birr service unavailable' };
    }
  },
};

export const processPayment = async (
  method: string,
  phone: string,
  amount: number,
  orderId: string
): Promise<{ success: boolean; transactionId?: string; payUrl?: string; message: string }> => {
  try {
    switch (method) {
      case 'mpesa': {
        const result = await mpesaEthiopiaService.initiateC2B(phone, amount, orderId);
        return {
          success: result.success,
          transactionId: result.transactionId,
          message: result.message,
        };
      }
      case 'telebirr': {
        const result = await telebirrService.initiatePayment(phone, amount, orderId);
        return {
          success: result.success,
          transactionId: result.outTradeNo,
          payUrl: result.toPayUrl,
          message: result.message,
        };
      }
      case 'cbebirr': {
        const result = await cbeBirrService.initiatePayment(phone, amount, orderId);
        return {
          success: result.success,
          transactionId: result.referenceId,
          message: result.message,
        };
      }
      case 'cash':
        return { success: true, message: 'Pay on delivery / counter settlement' };
      default:
        return { success: false, message: 'Invalid payment method' };
    }
  } catch (error: any) {
    console.error('Payment error:', error);
    return { success: false, message: 'Payment failed. Please try again.' };
  }
};
