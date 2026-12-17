import { Router } from 'express';
import { z } from 'zod';
import { auth, tenancy } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { PRIORITIES } from '../models/organization.js';
import {
  createTicket,
  getTicket,
  listTickets,
  type NewTicket,
} from '../services/tickets.js';
import { idParams, objectId } from './members.js';

const createBody = z
  .object({
    subject: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(10_000),
    category: z.string().trim().min(1).max(40),
    priority: z.enum(PRIORITIES).default('medium'),
    requesterId: objectId.optional(),
  })
  .strict();

const listQuery = z
  .object({
    cursor: z
      .string()
      .regex(/^\d{1,15}_[0-9a-f]{24}$/i, 'Invalid cursor.')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

const ticketsRouter = Router();
ticketsRouter.use(auth, tenancy);

ticketsRouter.post('/', validate({ body: createBody }), async (req, res) => {
  res.status(201).json(await createTicket(req.body as NewTicket));
});

ticketsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  res.json(await listTickets(req.query as z.infer<typeof listQuery>));
});

ticketsRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await getTicket(req.params.id as string));
});

export { ticketsRouter };
