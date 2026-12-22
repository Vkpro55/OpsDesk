import { Router } from 'express';
import { z } from 'zod';
import { getContext } from '../middleware/requestContext.js';
import { auth, tenancy } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { enqueue } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';

// Development-only helpers (not mounted in production).
const devRouter = Router();

// A webhook receiver (no auth) that answers 502 to the first `fails` calls for
// each key, then 200, to watch the worker retry with backoff.
const flakyCalls = new Map<string, number>();
devRouter.post(
  '/flaky-webhook',
  validate({
    query: z.object({
      key: z.string().max(100).default('default'),
      fails: z.coerce.number().int().min(0).max(20).default(3),
    }),
  }),
  (req, res) => {
    const { key, fails } = req.query as unknown as { key: string; fails: number };
    const call = (flakyCalls.get(key) ?? 0) + 1;
    flakyCalls.set(key, call);
    const status = call <= fails ? 502 : 200;
    logger.info({ key, call, status, delivery: req.get('X-OpsDesk-Delivery') }, 'flaky webhook called');
    res.sendStatus(status);
  },
);

// Answers after `ms`, to watch a shutdown wait for an in-flight request.
devRouter.get(
  '/slow',
  validate({ query: z.object({ ms: z.coerce.number().int().min(0).max(60_000).default(5000) }) }),
  async (req, res) => {
    const { ms } = req.query as unknown as { ms: number };
    await new Promise((resolve) => setTimeout(resolve, ms));
    res.json({ ms });
  },
);

// Throws on purpose: the error should reach Sentry with the requestId the logs show.
devRouter.get('/boom', () => {
  throw new Error('Deliberate error from /dev/boom');
});

devRouter.use(auth, tenancy);

// Adds a job that sleeps, to watch the worker pick it up with this request's
// requestId, and to try a shutdown in the middle of it.
devRouter.post(
  '/jobs/sleep',
  validate({ body: z.object({ ms: z.number().int().min(0).max(60_000).default(5000) }) }),
  async (req, res) => {
    const job = await enqueue('report-generation', 'dev.sleep', { ms: req.body.ms });
    res.status(202).json({ jobId: job.id, requestId: getContext()!.requestId });
  },
);

export { devRouter };
