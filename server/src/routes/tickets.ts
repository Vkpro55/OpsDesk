import { Router } from 'express';
import { z } from 'zod';
import { auth, tenancy } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { VISIBILITIES } from '../models/message.js';
import { PRIORITIES } from '../models/organization.js';
import { TICKET_STATUSES } from '../models/ticket.js';
import {
  listForViewer,
  postMessage,
  type NewMessage,
} from '../services/messages.js';
import {
  changeStatus,
  countTickets,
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
    status: z
      .string()
      .transform((s) => s.split(','))
      .pipe(z.array(z.enum(TICKET_STATUSES)))
      .optional(),
  })
  .strict();

const messageBody = z
  .object({
    body: z.string().trim().min(1).max(10_000),
    visibility: z.enum(VISIBILITIES).default('public'),
    mentions: z.array(objectId).max(20).default([]),
  })
  .strict();

const statusBody = z.object({ to: z.enum(TICKET_STATUSES) }).strict();

const ticketsRouter = Router();
ticketsRouter.use(auth, tenancy);

ticketsRouter.post('/', validate({ body: createBody }), async (req, res) => {
  res.status(201).json(await createTicket(req.body as NewTicket));
});

ticketsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  res.json(await listTickets(req.query as z.infer<typeof listQuery>));
});

ticketsRouter.get('/counts', async (_req, res) => {
  res.json(await countTickets());
});

ticketsRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await getTicket(req.params.id as string));
});

ticketsRouter.get(
  '/:id/messages',
  validate({ params: idParams }),
  async (req, res) => {
    res.json(await listForViewer(req.params.id as string));
  },
);

ticketsRouter.post(
  '/:id/messages',
  validate({ params: idParams, body: messageBody }),
  async (req, res) => {
    res
      .status(201)
      .json(await postMessage(req.params.id as string, req.body as NewMessage));
  },
);

ticketsRouter.post(
  '/:id/status',
  validate({ params: idParams, body: statusBody }),
  async (req, res) => {
    res.json(await changeStatus(req.params.id as string, req.body.to));
  },
);

export { ticketsRouter };
