
import crypto from 'crypto';

export function generateNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateTimestamp(): string {
  return Math.floor(Date.now() / 1000).toString();
}

export function createSignString(
  payload: Record<string, any>
): string {
  const params: Record<string, any> = {};

  for (const [key, value] of Object.entries(payload)) {
    if (key === 'sign' || key === 'sign_type') continue;

    if (key === 'biz_content' && value) {
      Object.assign(params, value);
    } else {
      params[key] = value;
    }
  }

  return Object.keys(params)
    .filter(key => params[key] !== undefined && params[key] !== null)
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');
}

export function signTelebirrRequest(
  payload: Record<string, any>,
  privateKey: string
): string {
  const signString = createSignString(payload);

  // Telebirr's signature guide demonstrates
  // SHA256withRSAandMGF1 (RSA-PSS).
  return crypto.sign(
    'sha256',
    Buffer.from(signString, 'utf8'),
    {
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    }
  ).toString('base64');
}
