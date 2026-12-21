import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { type DefaultEventsMap, Server } from 'socket.io';
import { config } from '../config/config.js';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import redis from '../utils/redis.js';
import { type SocketData, socketAuth } from './auth.js';
import { registerRooms, userRoom } from './rooms.js';

export let io:
  | Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>
  | undefined;
let pubsub: Redis[] = [];

export function attachSockets(httpServer: HttpServer) {
  const pub = redis.duplicate({ enableOfflineQueue: true });
  const sub = pub.duplicate();
  pubsub = [pub, sub];
  io = new Server(httpServer, {
    cors: { origin: config.clientUrl, credentials: true },
    transports: ['websocket'],
    adapter: createAdapter(pub, sub),
  });
  io.use(socketAuth);
  io.on('connection', (socket) => {
    socket.use((_event, next) =>
      asyncLocalStorage.run({ requestId: randomUUID(), ...socket.data }, next),
    );
    registerRooms(socket);
  });
  return io;
}

export async function disconnectUser(orgId: string, userId: string) {
  const sockets = (await io?.in(userRoom(userId)).fetchSockets()) ?? [];
  for (const s of sockets) if (s.data.orgId === orgId) s.disconnect(true);
}

export async function closeSockets() {
  await io?.close();
  await Promise.all(pubsub.map((c) => c.quit()));
}
