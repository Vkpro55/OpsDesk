import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { idParams, objectId, validate } from '../middleware/validate.js';
import { TICKET_STATUSES } from '../models/ticket.js';
import { findReportFile, requestTicketExport, type ExportFilters } from '../services/reports.js';

// The ticket list's filters, as the queue screen sends them.
const exportBody = z
  .object({
    status: z.array(z.enum(TICKET_STATUSES)).max(TICKET_STATUSES.length).optional(),
    assignee: z.enum(['me', 'none']).optional(),
    requester: objectId.optional(),
  })
  .strict();

const reportsRouter = Router();
reportsRouter.use(auth, tenancy, rbac('agent'), rateLimit());

reportsRouter.post('/tickets', rateLimit('expensive'), validate({ body: exportBody }), async (req, res) => {
  res.status(202).json(await requestTicketExport(req.body as ExportFilters));
});

reportsRouter.get('/:id/download', validate({ params: idParams }), async (req, res) => {
  const file = await findReportFile(req.params.id as string);
  res.attachment(file.name);
  res.type('text/csv');
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  res.sendFile(file.path);
});

export { reportsRouter };
