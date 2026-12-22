import { Router } from 'express';
import { z } from 'zod';
import { QUEUES, type QueueName } from '../jobs/queues.js';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { discardJob, jobsOverview, retryJob } from '../services/jobs.js';

// BullMQ ids are numbers or our own `<kind>_<id>`; a dead-letter id is an ObjectId.
const jobParams = z.object({ queue: z.enum(QUEUES), id: z.string().regex(/^[\w-]{1,200}$/) });

const adminRouter = Router();
adminRouter.use(auth, tenancy, rbac('manager'), rateLimit());

adminRouter.get('/jobs', async (_req, res) => {
  res.json(await jobsOverview());
});

adminRouter.post('/jobs/:queue/:id/retry', validate({ params: jobParams }), async (req, res) => {
  await retryJob(req.params.queue as QueueName, req.params.id as string);
  res.status(204).end();
});

adminRouter.delete('/jobs/:queue/:id', validate({ params: jobParams }), async (req, res) => {
  await discardJob(req.params.queue as QueueName, req.params.id as string);
  res.status(204).end();
});

export { adminRouter };
