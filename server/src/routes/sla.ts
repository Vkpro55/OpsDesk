import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { RANGES, slaSummary } from '../services/slaSummary.js';

const summaryQuery = z
  .object({ range: z.enum(Object.keys(RANGES) as [keyof typeof RANGES]).default('30d') })
  .strict();

const slaRouter = Router();
slaRouter.use(auth, tenancy, rbac('manager'), rateLimit());

slaRouter.get('/summary', validate({ query: summaryQuery }), async (req, res) => {
  // validate() has replaced req.query with the parsed output (range defaults to 30d).
  res.json(await slaSummary((req.query as { range: keyof typeof RANGES }).range));
});

export { slaRouter };
