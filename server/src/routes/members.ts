import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { ROLES } from '../models/membership.js';
import { createInvite } from '../services/invites.js';
import { email } from './auth.js';

const inviteBody = z.object({
  email,
  role: z.enum(ROLES).exclude(['owner']),
});

const membersRouter = Router();
membersRouter.use(auth, tenancy);

membersRouter.post(
  '/invites',
  rbac('manager'),
  validate({ body: inviteBody }),
  async (req, res) => {
    res.status(201).json(await createInvite(req.body.email, req.body.role));
  },
);

export { membersRouter };
