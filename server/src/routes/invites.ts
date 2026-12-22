import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { acceptInvite, previewInvite } from '../services/invites.js';
import { startSession } from './auth.js';

const tokenParams = z.object({ token: z.string().min(1).max(128) });

const acceptBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(1).max(128).optional(),
  idToken: z.string().min(1).max(4096).optional(),
});

const invitesRouter = Router();

invitesRouter.get(
  '/:token',
  validate({ params: tokenParams }),
  async (req, res) => {
    res.json(await previewInvite(req.params.token as string));
  },
);

invitesRouter.post(
  '/:token/accept',
  rateLimit('auth'),
  validate({ params: tokenParams, body: acceptBody }),
  async (req, res) => {
    const result = await acceptInvite(req.params.token as string, req.body);
    await startSession(res, 201, result);
  },
);

export { invitesRouter };
