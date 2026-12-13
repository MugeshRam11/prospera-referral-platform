import { RequestHandler } from 'express';

import { createHmac, randomInt } from 'node:crypto';
import { prisma } from '../lib/prisma';
import { config } from '../config';

// Atomically reserve across API workers before password, OTP or invitation checks.
export async function reserveRequests(scope: string, limit: number) {
  const key = createHmac('sha256', config.OTP_SECRET).update('request:' + scope).digest('hex');
  const result = await prisma.$queryRaw<{ hits: number }[]>`
    INSERT INTO auth_request_buckets (key, hits, expires_at) VALUES (${key}, 1, now() + interval '1 minute')
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN auth_request_buckets.expires_at <= now() THEN 1 ELSE auth_request_buckets.hits + 1 END,
      expires_at = CASE WHEN auth_request_buckets.expires_at <= now() THEN now() + interval '1 minute'
                   ELSE auth_request_buckets.expires_at END
    RETURNING hits`;
  if (randomInt(128) === 0) await prisma.authRequestBucket.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return result[0].hits <= limit;
}

// Additional process-local burst protection.
const buckets = new Map<string, number>();
let resetAt = 0;
export function resetAuthRateLimit() {
  buckets.clear();
  resetAt = 0;
}

export const authRateLimit: RequestHandler = async (req, res, next) => {
  const now = Date.now();
  if (now >= resetAt) {
    buckets.clear();
    resetAt = now + 60000;
  }
  const key = req.ip ?? 'unknown';
  const count = buckets.get(key) ?? 0;
  if (count >= 120 || (!count && buckets.size >= 10000)) {
    res.set('Retry-After', String(Math.ceil((resetAt - now) / 1000))).status(429)
      .json({ success: false, error: { message: 'Too many requests' } });
    return;
  }
  buckets.set(key, count + 1);
  if (config.NODE_ENV === 'production') {
    const email = typeof req.body?.email === 'string' && /\/login\/?$/i.test(req.originalUrl.split('?')[0])
      ? req.body.email.trim().toLowerCase() : '';
    if (!await reserveRequests('ip:' + key, 120) || (email && !await reserveRequests('login:' + email, 10))) {
      res.set('Retry-After', '60').status(429).json({ success: false, error: { message: 'Too many requests' } });
      return;
    }
  }
  next();
};
