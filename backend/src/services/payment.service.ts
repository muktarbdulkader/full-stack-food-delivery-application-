import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { env } from '../config/env';
import {
  generateNonce,
  generateTimestamp,
  signTelebirrRequest,
} from '../utils/telebirr-signature';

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
const normalizePemPrivateKey = (raw: string): string => {
  const trimmed = raw.replace(/\\n/g, '\n').trim();
  if (trimmed.includes('-----BEGIN')) {
    return trimmed;
  }
  const cleanB64 = trimmed.replace(/\s+/g, '');
  const lines = cleanB64.match(/.{1,64}/g) || [cleanB64];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
};

let cachedTelebirrPrivateKey: string | null = null;
let warnedMissingTelebirrKey = false;

const getTelebirrPrivateKey = (): string | null => {
  if (cachedTelebirrPrivateKey) return cachedTelebirrPrivateKey;

  if (env.telebirrPrivateKey && !isPlaceholder(env.telebirrPrivateKey)) {
    cachedTelebirrPrivateKey = normalizePemPrivateKey(env.telebirrPrivateKey);
    return cachedTelebirrPrivateKey;
  }

  if (!env.telebirrPrivateKeyPath || isPlaceholder(env.telebirrPrivateKeyPath)) {
    return null;
  }
  const resolvedPath = path.isAbsolute(env.telebirrPrivateKeyPath)
    ? env.telebirrPrivateKeyPath
    : path.resolve(process.cwd(), env.telebirrPrivateKeyPath);

  if (!fs.existsSync(resolvedPath)) {
    if (!warnedMissingTelebirrKey) {
      warnedMissingTelebirrKey = true;
      console.warn(`⚠️ Telebirr private key file not found at ${resolvedPath}; Telebirr live API disabled`);
    }
    return null;
  }

  cachedTelebirrPrivateKey = normalizePemPrivateKey(fs.readFileSync(resolvedPath, 'utf8'));
  return cachedTelebirrPrivateKey;
};

const getTelebirrMissingFields = (): string[] => {
  const missing: string[] = [];
  if (!getTelebirrPrivateKey()) missing.push('TELEBIRR_PRIVATE_KEY / TELEBIRR_PRIVATE_KEY_PATH');
  if (isPlaceholder(env.telebirrBaseUrl)) missing.push('TELEBIRR_BASE_URL');
  if (isPlaceholder(env.telebirrFabricAppId)) missing.push('TELEBIRR_FABRIC_APP_ID');
  if (isPlaceholder(env.telebirrAppSecret)) missing.push('TELEBIRR_APP_SECRET');
  if (isPlaceholder(env.telebirrMerchantAppId)) missing.push('TELEBIRR_MERCHANT_APP_ID');
  if (isPlaceholder(env.telebirrMerchantCode)) missing.push('TELEBIRR_MERCHANT_CODE');
  return missing;
};

const isTelebirrConfigured = (): boolean => getTelebirrMissingFields().length === 0;

const useSandboxTlsFallback =
  env.nodeEnv !== 'production' &&
  (/https:\/\/(\d+\.\d+\.\d+\.\d+|developerportal\.ethiotelebirr\.et)/.test(
    env.telebirrBaseUrl || ''
  ) ||
    process.env.TELEBIRR_ALLOW_SELF_SIGNED === 'true');

const telebirrHttp = axios.create({
  baseURL: (env.telebirrBaseUrl || 'https://developerportal.ethiotelebirr.et:38443/apiaccess/payment/gateway').replace(/\/$/, ''),
  timeout: env.telebirrTimeout || 15000,
  httpsAgent: useSandboxTlsFallback ? new https.Agent({ rejectUnauthorized: false }) : undefined,
  headers: {
    'Content-Type': 'application/json',
  },
});

let cachedFabricToken: string | null = null;
let tokenExpiry = 0;

interface TelebirrApiResponse {
  result?: string;
  code?: string | number;
  msg?: string;
  token?: string;
  biz_content?: {
    prepay_id?: string;
    merch_order_id?: string;
    payment_order_id?: string;
    trans_id?: string;
    trade_status?: string;
    order_status?: string;
    total_amount?: string;
  };
}

const getFabricToken = async (): Promise<string> => {
  if (cachedFabricToken && Date.now() < tokenExpiry) {
    return cachedFabricToken;
  }

  const response = await telebirrHttp.post<TelebirrApiResponse>(
    '/payment/v1/token',
    {
      appSecret: env.telebirrAppSecret,
    },
    {
      headers: {
        'X-APP-Key': env.telebirrFabricAppId,
      },
    }
  );

  const token = response.data.token;

  if (!token) {
    throw new Error(
      `Telebirr authentication failed: ${response.data.msg || 'Token missing'}`
    );
  }

  cachedFabricToken = token.startsWith('Bearer ')
    ? token
    : `Bearer ${token}`;

  tokenExpiry = Date.now() + 50 * 60 * 1000;

  return cachedFabricToken;
};

// Telebirr Ethiopia Payment Service
export const telebirrService = {

  /**
   * INITIATE PAYMENT
   */
  async initiatePayment(
    _phone: string,
    amount: number,
    orderId: string
  ): Promise<{
    success: boolean;
    outTradeNo?: string;
    prepayId?: string;
    toPayUrl?: string;
    simulated?: boolean;
    message: string;
  }> {

    try {
      if (!Number.isFinite(amount) || amount <= 0) {
        return {
          success: false,
          message: 'Invalid payment amount',
        };
      }

      // Generate a unique merchant transaction ID.
      const outTradeNo =
        `FG${orderId.replace(/[^a-zA-Z0-9]/g, '').slice(-20)}${Date.now()}`;

      const telebirrPrivateKey = getTelebirrPrivateKey();
      const missingFields = getTelebirrMissingFields();
      if (!isTelebirrConfigured() || !telebirrPrivateKey) {
        if (env.nodeEnv !== 'production') {
          console.log(
            `💳 [Telebirr Simulated] Missing ${missingFields.join(', ')} | Amount: ${amount} ETB | Order: ${orderId} | Tx: ${outTradeNo}`
          );
          return {
            success: true,
            simulated: true,
            outTradeNo,
            message: `Telebirr payment simulated (missing: ${missingFields.join(', ')})`,
          };
        }
        return {
          success: false,
          message: `Telebirr configuration incomplete (missing: ${missingFields.join(', ')})`,
        };
      }

      console.log(
        `📡 [Telebirr] Calling ${env.telebirrBaseUrl} | Amount: ${amount} ETB | Order: ${orderId} | Tx: ${outTradeNo}`
      );
      const token = await getFabricToken();

      const payload: Record<string, any> = {
        timestamp: generateTimestamp(),
        nonce_str: generateNonce(),
        method: 'payment.preorder',
        version: '1.0',

        biz_content: {
          appid: env.telebirrMerchantAppId,
          merch_code: env.telebirrMerchantCode,
          merch_order_id: outTradeNo,

          notify_url: env.telebirrNotifyUrl,
          redirect_url: env.telebirrReturnUrl,

          trade_type: 'Checkout',
          title: `FoodieGo Order ${orderId.slice(-8)}`,
          total_amount: amount.toFixed(2),
          trans_currency: 'ETB',
          timeout_express: '120m',
          business_type: 'BuyGoods',
        },
      };

      payload.sign = signTelebirrRequest(
        payload,
        telebirrPrivateKey
      );

      payload.sign_type = 'SHA256WithRSA';

      const response = await telebirrHttp.post<TelebirrApiResponse>(
        '/payment/v1/merchant/preOrder',
        payload,
        {
          headers: {
            'X-APP-Key': env.telebirrFabricAppId,
            Authorization: token,
          },
        }
      );

      const result = response.data;

      if (
        String(result.code) !== '0' ||
        result.result === 'FAIL'
      ) {
        console.error('Telebirr order error:', result);

        return {
          success: false,
          message: result.msg || 'Telebirr order creation failed',
        };
      }

      const prepayId = result.biz_content?.prepay_id;

      if (!prepayId) {
        return {
          success: false,
          message: 'Telebirr did not return a payment reference',
        };
      }

      // Generate checkout request using the same merchant
      // RSA private key and signed checkout parameters.
      const checkoutPayload: Record<string, any> = {
        appid: env.telebirrMerchantAppId,
        merch_code: env.telebirrMerchantCode,
        nonce_str: generateNonce(),
        prepay_id: prepayId,
        timestamp: generateTimestamp(),
      };

      const checkoutSign = signTelebirrRequest(
        checkoutPayload,
        telebirrPrivateKey
      );

      const rawRequest = new URLSearchParams({
        ...checkoutPayload,
        sign: checkoutSign,
        sign_type: 'SHA256WithRSA',
      }).toString();

      let toPayUrl: string | undefined;
      if (env.telebirrWebCheckoutUrl) {
        const cleanBase = env.telebirrWebCheckoutUrl.replace(/[?&]+$/, '');
        const separator = cleanBase.includes('?') ? '&' : '?';
        toPayUrl = `${cleanBase}${separator}${rawRequest}&version=1.0&trade_type=Checkout`;
      }

      if (toPayUrl) {
        console.log(`✅ [Telebirr] PreOrder created (prepayId=${prepayId}) -> WebCheckout URL ready`);
      } else {
        console.warn(`⚠️ [Telebirr] PreOrder created (prepayId=${prepayId}) but TELEBIRR_WEB_CHECKOUT_URL is missing`);
      }

      return {
        success: true,
        outTradeNo,
        prepayId,
        toPayUrl,
        message: toPayUrl
          ? 'Telebirr checkout created successfully'
          : 'Payment order created; checkout URL configuration is missing',
      };

    } catch (error: any) {
      console.error(
        'Telebirr initiation error:',
        error.response?.data || error.message
      );

      return {
        success: false,
        message: 'Unable to initiate Telebirr payment',
      };
    }
  },

  /**
   * VERIFY PAYMENT
   */
  async verifyPayment(outTradeNo: string): Promise<{
    status: 'pending' | 'paid' | 'failed';
    amount?: number;
    paymentOrderId?: string;
    transactionId?: string;
  }> {

    try {
      const telebirrPrivateKey = getTelebirrPrivateKey();
      if (!isTelebirrConfigured() || !telebirrPrivateKey) {
        return { status: 'pending' };
      }

      const token = await getFabricToken();

      const payload: Record<string, any> = {
        timestamp: generateTimestamp(),
        nonce_str: generateNonce(),
        method: 'payment.queryorder',
        version: '1.0',

        biz_content: {
          appid: env.telebirrMerchantAppId,
          merch_code: env.telebirrMerchantCode,
          merch_order_id: outTradeNo,
        },
      };

      payload.sign = signTelebirrRequest(
        payload,
        telebirrPrivateKey
      );

      payload.sign_type = 'SHA256WithRSA';

      const response = await telebirrHttp.post<TelebirrApiResponse>(
        '/payment/v1/merchant/queryOrder',
        payload,
        {
          headers: {
            'X-APP-Key': env.telebirrFabricAppId,
            Authorization: token,
          },
        }
      );

      const result = response.data;

      if (String(result.code) !== '0') {
        return { status: 'pending' };
      }

      const details = result.biz_content;

      if (!details) {
        return { status: 'pending' };
      }

      switch (details.trade_status) {

        case 'PAY_SUCCESS':
          return {
            status: 'paid',
            amount: Number(details.total_amount),
            paymentOrderId: details.payment_order_id,
            transactionId: details.trans_id,
          };

        case 'PAY_FAILED':
        case 'ORDER_CLOSED':
          return { status: 'failed' };

        default:
          return { status: 'pending' };
      }

    } catch (error: any) {
      console.error(
        'Telebirr verification error:',
        error.response?.data || error.message
      );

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
