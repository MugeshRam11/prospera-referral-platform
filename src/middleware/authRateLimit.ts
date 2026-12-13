import { RequestHandler } from 'express';

// Single-process deployment. Clear stale keys even if an IP never returns.
const buckets = new Map<string, number>();
let resetAt = 0;
export function resetAuthRateLimit() {
  buckets.clear();
  resetAt = 0;
}

export const authRateLimit: RequestHandler = (req, res, next) => {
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
  next();
};
