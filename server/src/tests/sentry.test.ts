import type { ErrorEvent } from '@sentry/node';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import app from '../app.js';
import { scrubEvent } from '../utils/sentry.js';

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/node', async (original) => ({ ...(await original<object>()), captureException }));

beforeEach(() => captureException.mockClear());

it('a 500 goes to Sentry tagged with the requestId the response (and the log) carries', async () => {
  const res = await request(app).get('/api/v1/dev/boom').set('x-request-id', 'req-boom-1');
  expect(res.status).toBe(500);
  expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', requestId: 'req-boom-1' });
  expect(captureException).toHaveBeenCalledTimes(1);
  const [err, hint] = captureException.mock.calls[0];
  expect(err.message).toBe('Deliberate error from /dev/boom');
  expect(hint.tags.requestId).toBe('req-boom-1');
});

it('expected errors (4xx) are not sent', async () => {
  await request(app).get('/api/v1/nope');
  await request(app).post('/api/v1/auth/login').send({ email: 'not-an-email' });
  expect(captureException).not.toHaveBeenCalled();
});

it('scrubbing keeps method and url only, with invite tokens hidden', () => {
  const event = scrubEvent({
    type: undefined,
    request: {
      method: 'POST',
      url: 'https://opsdesk.example/api/v1/invites/abc123/accept',
      data: { password: 'hunter2' },
      cookies: { rt: 'secret' },
      headers: { authorization: 'Bearer x' },
      query_string: 'token=abc',
    },
    breadcrumbs: [{ data: { url: '/invite/abc123' } }],
  } as ErrorEvent);
  expect(event.request).toEqual({ method: 'POST', url: 'https://opsdesk.example/api/v1/invites/[token]/accept' });
  expect(event.breadcrumbs![0].data!.url).toBe('/invites/[token]');
});
