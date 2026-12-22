import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { idParams, validate } from '../middleware/validate.js';
import { ROLES } from '../models/membership.js';
import { createInvite, resendInvite } from '../services/invites.js';
import { changeRole, listMembers, listStaff, removeMember } from '../services/members.js';
import { email } from './auth.js';

const role = z.enum(ROLES).exclude(['owner']);
const inviteBody = z.object({ email, role });
const roleBody = z.object({ role });

const membersRouter = Router();

// Agents need names to @mention; defined before the manager-only guard below.
membersRouter.get('/staff', auth, tenancy, rbac('agent'), rateLimit(), async (_req, res) => {
  res.json(await listStaff());
});

membersRouter.use(auth, tenancy, rbac('manager'), rateLimit());

membersRouter.get('/', async (_req, res) => {
  res.json(await listMembers());
});

membersRouter.patch(
  '/:id',
  validate({ params: idParams, body: roleBody }),
  async (req, res) => {
    res.json(await changeRole(req.params.id as string, req.body.role));
  },
);

membersRouter.delete(
  '/:id',
  validate({ params: idParams }),
  async (req, res) => {
    await removeMember(req.params.id as string);
    res.status(204).end();
  },
);

membersRouter.post(
  '/invites',
  validate({ body: inviteBody }),
  async (req, res) => {
    res.status(201).json(await createInvite(req.body.email, req.body.role));
  },
);

membersRouter.post(
  '/invites/:id/resend',
  validate({ params: idParams }),
  async (req, res) => {
    res.json(await resendInvite(req.params.id as string));
  },
);

export { membersRouter };
