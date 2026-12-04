import { config } from '../src/config.js';

// In-memory sliding-window rate limiting per client IP. Disabled for local use unless
// RATE_LIMIT=true (enabled by default when hosted).
const stores = [];

export function customRateLimiter(limit, windowMs) {
  if (!config.rateLimit) return (req, res, next) => next();
  const hits = new Map();
  stores.push({ hits, windowMs });
  return (req, res, next) => {
    // CF-Connecting-IP is set by Cloudflare (tunnel); the first X-Forwarded-For entry can be forged.
    const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      res.setHeader('Retry-After', Math.ceil((windowMs - (now - recent[0])) / 1000));
      return res.status(429).json({ error: 'Too many requests, please try again later.' });
    }
    recent.push(now);
    hits.set(ip, recent);
    next();
  };
}

// Drop idle IPs so the maps don't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const { hits, windowMs } of stores) {
    for (const [ip, times] of hits) if (!times.some((t) => now - t < windowMs)) hits.delete(ip);
  }
}, 10 * 60 * 1000).unref();
