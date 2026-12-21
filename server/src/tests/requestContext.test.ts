import express from 'express';
import request from 'supertest';
import { expect, it } from 'vitest';
import { getContext, requestContext } from '../middleware/requestContext.js';

it('exposes the request id to downstream code and echoes it in the header', async () => {
  const app = express();
  app.use(requestContext);
  app.get('/', async (_req, res) => {
    await new Promise((r) => setTimeout(r, 1));
    res.json({ id: getContext()?.requestId });
  });

  const res = await request(app).get('/');
  expect(res.body.id).toBe(res.headers['x-request-id']);
});

it('logging extra fields never changes the request context (pino merges into the mixin object)', async () => {
  const { logger } = await import('../utils/logger.js');
  const { runAs } = await import('../middleware/requestContext.js');
  runAs({ requestId: 'r1', orgId: 'org-a' }, () => {
    logger.info({ orgId: 'org-b', extra: 1 }, 'context test');
    expect(getContext()).toEqual({ requestId: 'r1', orgId: 'org-a' });
  });
});
