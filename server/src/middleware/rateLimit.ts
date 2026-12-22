import type { NextFunction, Request, Response } from 'express';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { config } from '../config/config.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';
import { getContext } from './requestContext.js';

type Tier = 'read' | 'write' | 'expensive' | 'auth';

// Counted in Redis so every API server shares one count per key.
const prefix = config.nodeEnv === 'test' ? 'rl-test' : 'rl';
const perMinute = (name: string, points: number) =>
  new RateLimiterRedis({ storeClient: redis, keyPrefix: `${prefix}:${name}`, points, duration: 60 });

// Requests per minute, per user and per org; auth runs before there is a user, so per IP.
export const limiters = {
  read: { user: perMinute('read:user', 300), org: perMinute('read:org', 3000) },
  write: { user: perMinute('write:user', 60), org: perMinute('write:org', 600) },
  expensive: { user: perMinute('expensive:user', 20), org: perMinute('expensive:org', 100) },
  auth: { ip: perMinute('auth:ip', 10) },
};

// Off in tests (every file logs in from 127.0.0.1); rateLimit.test turns it on.
export const rateLimitSwitch = { on: config.nodeEnv !== 'test' };

// rateLimit() picks read or write by method. 'expensive' is stacked on top of that,
// so a search also counts against the user's read budget.
export const rateLimit = (tier?: Tier) => async (req: Request, res: Response, next: NextFunction) => {
  if (!rateLimitSwitch.on) return next();
  const t = tier ?? (req.method === 'GET' ? 'read' : 'write');
  const ctx = getContext()!;
  const checks =
    t === 'auth'
      ? [limiters.auth.ip.consume(req.ip ?? 'unknown')]
      : [limiters[t].user.consume(ctx.userId!), limiters[t].org.consume(ctx.orgId!)];
  const results = await Promise.allSettled(checks);

  const refused = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  // ponytail: Redis down means no limits (fail open) rather than no API.
  const broken = refused.find((r) => !(r instanceof RateLimiterRes));
  if (broken) {
    logger.warn({ err: broken }, 'rate limiter unavailable');
    return next();
  }
  if (refused.length) {
    const waitMs = Math.max(...(refused as RateLimiterRes[]).map((r) => r.msBeforeNext));
    res.set({ 'Retry-After': String(Math.ceil(waitMs / 1000)), 'RateLimit-Remaining': '0' });
    throw new AppError('RATE_LIMITED', 429, 'Too many requests. Try again shortly.');
  }
  const left = results.map((r) => (r as PromiseFulfilledResult<RateLimiterRes>).value.remainingPoints);
  res.set('RateLimit-Remaining', String(Math.min(...left)));
  next();
};
