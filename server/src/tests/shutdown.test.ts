import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { shutdown } from '../lifecycle/shutdown.js';
import { attachSockets } from '../sockets/index.js';

it('SIGTERM: readiness fails at once, an in-flight request still finishes, then the process exits 0', async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_shutdown' });
  const events: string[] = [];
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    events.push(`exit ${code}`);
  }) as never);

  const server = app.listen(0);
  attachSockets(server);
  const { port } = server.address() as AddressInfo;
  const slow = fetch(`http://localhost:${port}/api/v1/dev/slow?ms=1500`).then(async (res) => {
    events.push(`slow ${res.status}`);
  });
  await new Promise((resolve) => setTimeout(resolve, 200));

  void shutdown(server, 'SIGTERM');
  const ready = await request(app).get('/api/v1/health/ready');
  expect(ready.status).toBe(503);
  expect(ready.body).toEqual({ status: 'shutting_down' });
  await expect(fetch(`http://localhost:${port}/api/v1/health/live`)).rejects.toThrow();

  await slow;
  await vi.waitFor(() => expect(exit).toHaveBeenCalled(), { timeout: 10_000 });
  expect(events).toEqual(['slow 200', 'exit 0']);
});
