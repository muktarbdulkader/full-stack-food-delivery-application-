import { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const stores = new Map<string, Map<string, RateLimitEntry>>();

export const createRateLimiter = (options: {
  name: string;
  windowMs: number;
  max: number;
  message?: string;
}) => {
  const store = new Map<string, RateLimitEntry>();
  stores.set(options.name, store);

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const emailKey = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
    const key = `${ip}:${emailKey}`;
    const now = Date.now();

    const entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    entry.count += 1;
    if (entry.count > options.max) {
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        status: 'error',
        success: false,
        message:
          options.message ||
          `Too many requests. Please wait ${retryAfterSec} seconds and try again.`,
      });
      return;
    }

    next();
  };
};

export const loginRateLimiter = createRateLimiter({
  name: 'login',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // 20 attempts per IP+email per 15 min window
  message: 'Too many login attempts. Please wait before trying again.',
});

export const authSensitiveRateLimiter = createRateLimiter({
  name: 'auth-sensitive',
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many authentication requests. Please try again later.',
});

export const clearRateLimits = (): void => {
  for (const store of stores.values()) {
    store.clear();
  }
};
