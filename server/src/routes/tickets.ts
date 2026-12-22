import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { acceptFiles } from '../middleware/upload.js';
import { idParams, objectId, validate } from '../middleware/validate.js';
import { findAttachment, toUploads } from '../services/attachments.js';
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

const createBody = z
  .object({
    subject: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(10_000),
    category: z.string().trim().min(1).max(40),
    priority: z.enum(PRIORITIES).default('medium'),
    requesterId: objectId.optional(),
  })
  .strict();

// Comma-separated list, e.g. ?status=open,in_progress.
const csv = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .transform((s) => s.split(','))
    .pipe(z.array(item).max(20))
    .optional();
const instant = z.iso
  .datetime({ offset: true })
  .transform((s) => new Date(s))
  .optional();

// List filters. The parsed object is the only input to the Mongo query (no req.query pass-through).
// Saved views store the same keys as strings.
export const ticketFilterQuery = z
  .object({
    status: csv(z.enum(TICKET_STATUSES)),
    priority: csv(z.enum(PRIORITIES)),
    assignee: z.union([z.enum(['me', 'none']), objectId]).optional(),
    requester: objectId.optional(),
    category: z.string().trim().min(1).max(40).optional(),
    tags: csv(z.string().trim().min(1).max(40)),
    createdFrom: instant,
    createdTo: instant,
    slaState: z.enum(['at_risk', 'breached']).optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const listQuery = ticketFilterQuery
  .extend({
    // updatedAt-ms_id for sort=updated; a plain offset for sort=relevance.
    cursor: z
      .string()
      .regex(/^(\d{1,15}_[0-9a-f]{24}|\d{1,4})$/i, 'Invalid cursor.')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    sort: z.enum(['relevance', 'updated']).optional(),
  })
  .strict();

const messageBody = z
  .object({
    body: z.string().trim().min(1).max(10_000),
    visibility: z.enum(VISIBILITIES).default('public'),
    // A multipart form sends one mention as a plain string.
    mentions: z
      .preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(objectId).max(20))
      .default([]),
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
ticketsRouter.use(auth, tenancy, rateLimit());

// JSON, or multipart with the same fields plus up to 5 "files".
ticketsRouter.post('/', acceptFiles, validate({ body: createBody }), async (req, res) => {
  res.status(201).json(await createTicket(req.body as NewTicket, toUploads(req.files as Express.Multer.File[])));
});

// A text search costs far more than a list page.
const searchLimit = rateLimit('expensive');
ticketsRouter.get(
  '/',
  (req, res, next) => (req.query.q ? searchLimit(req, res, next) : next()),
  validate({ query: listQuery }),
  async (req, res) => {
    // validate() has replaced req.query with listQuery's parsed output.
    res.json(await listTickets(req.query as unknown as z.infer<typeof listQuery>));
  },
);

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
  acceptFiles,
  validate({ params: idParams, body: messageBody }),
  async (req, res) => {
    res
      .status(201)
      .json(
        await postMessage(
          req.params.id as string,
          req.body as NewMessage,
          toUploads(req.files as Express.Multer.File[]),
        ),
      );
  },
);

ticketsRouter.get(
  '/:id/attachments/:attachmentId',
  validate({ params: z.object({ id: objectId, attachmentId: objectId }) }),
  async (req, res) => {
    const file = await findAttachment(req.params.id as string, req.params.attachmentId as string);
    // Always a download, never rendered in our origin; no sniffing past the checked type.
    res.attachment(file.name);
    res.type(file.contentType);
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    res.sendFile(file.path);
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
