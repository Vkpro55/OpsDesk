import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { io as connectClient, type Socket as Client } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import app from '../app.js';
import { config } from '../config/config.js';
import { getContext } from '../middleware/requestContext.js';
import { Membership } from '../models/membership.js';
import { Organization } from '../models/organization.js';
import { User } from '../models/user.js';
import { signAccessToken } from '../services/tokens.js';
import { attachSockets, closeSockets, io } from '../sockets/index.js';
import { hashPassword } from '../utils/password.js';
import redis from '../utils/redis.js';

let server: Server;
let url: string;
let orgId: string;
let ownerToken: string;
let agent: { userId: string; membershipId: string; token: string };
const clients: Client[] = [];

const connect = (auth: Record<string, unknown> = {}) =>
  new Promise<Client>((resolve, reject) => {
    const s = connectClient(url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth,
    });
    clients.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_sockets' });
  await mongoose.connection.dropDatabase();
  await Promise.all([User.init(), Organization.init(), Membership.init()]);

  server = app.listen(0);
  attachSockets(server);
  await once(server, 'listening');
  url = `http://localhost:${(server.address() as AddressInfo).port}`;

  const res = await request(app).post('/api/v1/auth/signup').send({
    orgName: 'Acme',
    name: 'Owner',
    email: 'owner@acme.com',
    password: 'correct-horse',
  });
  orgId = res.body.org.id;
  ownerToken = res.body.accessToken;

  const user = await User.create({
    email: 'agent@acme.com',
    name: 'Agent',
    passwordHash: await hashPassword('correct-horse'),
  });
  const m = await Membership.create({ orgId, userId: user._id, role: 'agent' });
  agent = {
    userId: user.id,
    membershipId: m.id,
    token: signAccessToken(user.id, orgId),
  };
});

afterAll(async () => {
  clients.forEach((c) => c.close());
  await closeSockets();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await redis.quit();
});

it('refuses a socket with no token, a bad token or a forged token', async () => {
  const forged = jwt.sign({ orgId }, 'not-the-secret', {
    subject: agent.userId,
  });
  for (const auth of [{}, { token: 'garbage' }, { token: forged }])
    await expect(connect(auth)).rejects.toThrow('UNAUTHENTICATED');
});

it('accepts a valid token and runs handlers in the member’s context', async () => {
  io!.on('connection', (socket) =>
    socket.on('whoami', (ack: (ctx: unknown) => void) => ack(getContext())),
  );
  const s = await connect({ token: agent.token });
  expect(await s.emitWithAck('whoami')).toMatchObject({
    orgId,
    userId: agent.userId,
    role: 'agent',
    requestId: expect.any(String),
  });
});

it('removing a member disconnects their sockets and refuses new ones', async () => {
  const s = await connect({ token: agent.token });
  const gone = new Promise((resolve) => s.on('disconnect', resolve));
  const del = await request(app)
    .delete(`/api/v1/members/${agent.membershipId}`)
    .set({ Authorization: `Bearer ${ownerToken}` });
  expect(del.status).toBe(204);
  expect(await gone).toBe('io server disconnect');
  await expect(connect({ token: agent.token })).rejects.toThrow(
    'UNAUTHENTICATED',
  );
});
