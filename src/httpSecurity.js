/**
 * Production security & resilience helpers shared by Talvo, Nchedo, and Efua Express servers:
 * - In-memory sliding-window per-IP rate limiter (protects CoinGecko & Gemini API quotas)
 * - Strict security headers (nosniff, Referrer-Policy, clickjacking protection / frame-ancestors)
 * - Safe text sanitization & clean JSON API 404 / error handlers (never leaks stack traces)
 */

export function sanitizeText(value, maxLen = 120) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function securityHeaders({ allowEmbedPathPrefix = null } = {}) {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()');
    res.removeHeader('X-Powered-By');

    const isEmbed =
      allowEmbedPathPrefix &&
      (req.path.startsWith(allowEmbedPathPrefix) || req.path.startsWith('/api/embed') || req.path.startsWith('/api/public'));

    if (isEmbed) {
      res.setHeader('Content-Security-Policy', 'frame-ancestors *');
    } else {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    }
    next();
  };
}

export function createRateLimiter({ windowMs = 60_000, max = 90, label = 'API' } = {}) {
  const buckets = new Map();

  // Periodically prune stale IP entries to keep memory strictly bounded
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, hits] of buckets.entries()) {
      const fresh = hits.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(ip);
      else buckets.set(ip, fresh);
    }
  }, Math.max(30_000, windowMs));
  cleanup.unref?.();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;

    const hits = (buckets.get(ip) || []).filter((ts) => ts > cutoff);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - hits.length - 1)));
    if (hits.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `${label} rate limit reached. Please retry in ${retryAfterSec}s.`,
        retryAfterSec,
      });
    }

    hits.push(now);
    buckets.set(ip, hits);
    if (buckets.size > 5000) {
      const oldestKey = buckets.keys().next().value;
      buckets.delete(oldestKey);
    }
    next();
  };
}

export function apiNotFoundHandler(req, res, next) {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: `API route not found: ${req.method} ${req.path}` });
  }
  return next();
}

export function apiErrorHandler(err, req, res, _next) {
  // Handle malformed JSON body cleanly without leaking stack trace
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Malformed JSON request body.' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload is too large.' });
  }
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  return res.status(status).json({
    error: status >= 500 ? 'Internal server error while processing request.' : err.message || 'Bad request.',
  });
}
