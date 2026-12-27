import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import * as Sentry from '@sentry/node';
import { AuthenticatedRequest } from './auth';

// Rate limiter for search endpoints
export const searchRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20, // 20 requests per minute
  message: {
    success: false,
    message: 'Too many requests. Please try again later.',
    retryAfter: 60
  },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  handler: (req, res) => {
    Sentry.metrics.count('rate_limit.exceeded', 1, {
      attributes: { endpoint: req.path }
    });
    Sentry.logger.warn('Rate limit exceeded', {
      ip: req.ip,
      endpoint: req.path,
      retryAfter: 60
    });
    res.status(429).json({
      success: false,
      message: 'Too many requests. Please try again later.',
      retryAfter: 60
    });
  }
});

// Rate limiter for magic link requests.
// Keyed by normalized email rather than IP — one shared office IP shouldn't
// block legitimate users, but one email address being bombarded should.
// 3 requests per email per minute — tolerates a user retrying a couple times
// (e.g. fat-fingered submit, or the first link landed in spam) while still
// blocking email bombing.
export const magicLinkRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  // Skip the limiter entirely if there's no email in the body. The route handler
  // returns 400 for that case immediately — no need to consume a rate-limit slot
  // or fall back to IP keying (we don't want to read req.ip at all).
  skip: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return !email;
  },
  // Safe to assume email exists here because of the skip above.
  keyGenerator: (req) => req.body.email.trim().toLowerCase(),
  // Silent rate-limit: respond with the SAME generic success message rather than 429.
  // This prevents leaking "this email recently requested a link" (which would also
  // partially leak account existence to anyone watching the response). Legit users
  // who hit submit twice quickly just see "if an account exists…" and check their
  // first email; attackers learn nothing.
  handler: (_req, res) => {
    res.status(200).json({
      success: true,
      message: 'If an account exists for this email, we sent you a sign-in link.'
    });
  }
});

function rateLimitHandler(retryAfterSeconds: number) {
  return (req: AuthenticatedRequest, res: import('express').Response) => {
    Sentry.metrics.count('rate_limit.exceeded', 1, {
      attributes: { endpoint: req.path }
    });
    Sentry.logger.warn('Rate limit exceeded', {
      ip: req.ip,
      userId: req.user?.id,
      endpoint: req.path,
      retryAfter: retryAfterSeconds
    });
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(429).json({
      success: false,
      error: 'Too many requests. Please try again later.',
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfter: retryAfterSeconds
    });
  };
}

export const createCourtUserRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as AuthenticatedRequest).user?.id || ipKeyGenerator(req.ip || ''),
  handler: rateLimitHandler(60 * 60)
});

export const createCourtIpRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ''),
  handler: rateLimitHandler(60 * 60)
});

export const deletionRequestUserRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as AuthenticatedRequest).user?.id || ipKeyGenerator(req.ip || ''),
  handler: rateLimitHandler(60 * 60)
});

export const deletionRequestIpRateLimit = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ''),
  handler: rateLimitHandler(24 * 60 * 60)
});

