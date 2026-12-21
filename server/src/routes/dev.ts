import { Router } from 'express';
import { z } from 'zod';
import { getContext } from '../middleware/requestContext.js';
import { auth, tenancy } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { enqueue } from '../jobs/queues.js';

// Development-only helpers (not mounted in production).
const devRouter = Router();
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
