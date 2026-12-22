import { Router } from 'express';
import { auth, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { idParams, validate } from '../middleware/validate.js';
import {
  listNotifications,
  markAllRead,
  markRead,
} from '../services/notifications.js';

// Every role; each user only ever sees their own (userId from the auth context).
const notificationsRouter = Router();
notificationsRouter.use(auth, tenancy, rateLimit());

notificationsRouter.get('/', async (_req, res) => {
  res.json(await listNotifications());
});

notificationsRouter.post('/read-all', async (_req, res) => {
  await markAllRead();
  res.status(204).end();
});

notificationsRouter.post(
  '/:id/read',
  validate({ params: idParams }),
  async (req, res) => {
    await markRead(req.params.id as string);
    res.status(204).end();
  },
);

export { notificationsRouter };
