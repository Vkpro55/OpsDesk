import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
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
  assignTicket,
  changeStatus,
  countTickets,
  createTicket,
  editTicket,
  getTicket,
  linkTickets,
  listTickets,
  mergeTickets,
  type NewTicket,
  type TicketEdit,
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
    assignee: z.enum(['me', 'none']).optional(),
    requester: objectId.optional(),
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

const assignBody = z.object({ assigneeId: objectId.nullable() }).strict();

const mergeBody = z.object({ targetId: objectId }).strict();
const linkBody = z.object({ ticketId: objectId }).strict();

const tag = z.string().trim().toLowerCase().min(1).max(30);
const editBody = z
  .object({
    priority: z.enum(PRIORITIES).optional(),
    category: z.string().trim().min(1).max(40).optional(),
    tags: z
      .array(tag)
      .max(20)
      .transform((tags) => [...new Set(tags)])
      .optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

const ticketsRouter = Router();
ticketsRouter.use(auth, tenancy);

ticketsRouter.post('/', validate({ body: createBody }), async (req, res) => {
  res.status(201).json(await createTicket(req.body as NewTicket));
});

ticketsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  // validate() has replaced req.query with listQuery's parsed output.
  res.json(await listTickets(req.query as unknown as z.infer<typeof listQuery>));
});

ticketsRouter.get('/counts', async (_req, res) => {
  res.json(await countTickets());
});

ticketsRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await getTicket(req.params.id as string));
});

ticketsRouter.patch(
  '/:id',
  rbac('agent'),
  validate({ params: idParams, body: editBody }),
  async (req, res) => {
    res.json(await editTicket(req.params.id as string, req.body as TicketEdit));
  },
);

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

ticketsRouter.post(
  '/:id/assign',
  rbac('agent'),
  validate({ params: idParams, body: assignBody }),
  async (req, res) => {
    res.json(await assignTicket(req.params.id as string, req.body.assigneeId));
  },
);

ticketsRouter.post(
  '/:id/merge',
  rbac('agent'),
  validate({ params: idParams, body: mergeBody }),
  async (req, res) => {
    res.json(await mergeTickets(req.params.id as string, req.body.targetId));
  },
);

ticketsRouter.post(
  '/:id/links',
  rbac('agent'),
  validate({ params: idParams, body: linkBody }),
  async (req, res) => {
    res.json(await linkTickets(req.params.id as string, req.body.ticketId));
  },
);

export { ticketsRouter };
