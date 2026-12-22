import { Router } from 'express';
import { z } from 'zod';
import { auth, rbac, tenancy } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { idParams, validate } from '../middleware/validate.js';
import { countFiltered } from '../services/tickets.js';
import { createView, deleteView, listViews, toViewDTO } from '../services/views.js';
import { ticketFilterQuery } from './tickets.js';

// The same strings the list takes in its query string; checked with the list's own schema.
const viewBody = z
  .object({
    name: z.string().trim().min(1).max(40),
    filters: z
      .record(z.string(), z.string())
      .refine((f) => ticketFilterQuery.safeParse(f).success, 'Invalid filters.'),
  })
  .strict();

// Saved views of the ticket queue, staff only.
const viewsRouter = Router();
viewsRouter.use(auth, tenancy, rbac('agent'), rateLimit());

// Each view with how many tickets match it now.
viewsRouter.get('/', async (_req, res) => {
  const views = await listViews();
  const items = await Promise.all(
    views.map(async (v) => {
      const dto = toViewDTO(v);
      const parsed = ticketFilterQuery.safeParse(dto.filters);
      return { ...dto, count: parsed.success ? await countFiltered(parsed.data) : null };
    }),
  );
  res.json({ items });
});

viewsRouter.post('/', validate({ body: viewBody }), async (req, res) => {
  const { name, filters } = req.body as z.infer<typeof viewBody>;
  res.status(201).json(toViewDTO(await createView(name, filters)));
});

viewsRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await deleteView(req.params.id as string);
  res.status(204).end();
});

export { viewsRouter };
