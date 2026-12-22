import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { ANALYTICS_RANGES, getAnalytics, type AnalyticsRange } from '../services/analytics.js';

const analyticsQuery = z
  .object({ range: z.enum(Object.keys(ANALYTICS_RANGES) as [AnalyticsRange]).default('30d') })
  .strict();

// "View team analytics": manager and above.
const analyticsRouter = Router();
analyticsRouter.use(auth, tenancy, rbac('manager'), rateLimit(), rateLimit('expensive'));

analyticsRouter.get('/', validate({ query: analyticsQuery }), async (req, res) => {
  const { cached, body } = await getAnalytics((req.query as { range: AnalyticsRange }).range);
  res.set('X-Cache', cached ? 'hit' : 'miss').json(body);
});

export { analyticsRouter };
