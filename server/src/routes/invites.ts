import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { previewInvite } from '../services/invites.js';

const tokenParams = z.object({ token: z.string().min(1).max(128) });

const invitesRouter = Router();

invitesRouter.get(
  '/:token',
  validate({ params: tokenParams }),
  async (req, res) => {
    res.json(await previewInvite(req.params.token as string));
  },
);

export { invitesRouter };
