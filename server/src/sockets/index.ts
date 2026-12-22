import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { type DefaultEventsMap, Server } from 'socket.io';
import { config } from '../config/config.js';
import { asyncLocalStorage } from '../middleware/requestContext.js';
import redis from '../utils/redis.js';
import { type SocketData, socketAuth } from './auth.js';
import { registerPresence } from './presence.js';
import { registerRooms, userRoom } from './rooms.js';

export let io:
  | Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>
  | undefined;
let pubsub: Redis[] = [];

// Per socket and event, in this server's memory: a socket lives on one server.
const socketLimits: Record<string, RateLimiterMemory> = {
  'typing:start': new RateLimiterMemory({ points: 10, duration: 10 }),
  'ticket:join': new RateLimiterMemory({ points: 20, duration: 10 }),
};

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
    socket.use(([event, ...args], next) => {
      if (!(event in socketLimits)) return asyncLocalStorage.run({ requestId: randomUUID(), ...socket.data }, next);
      // Over the limit: the event is dropped, and its ack (if any) says why.
      socketLimits[event].consume(socket.id).then(
        () => asyncLocalStorage.run({ requestId: randomUUID(), ...socket.data }, next),
        () => {
          const ack = args.at(-1);
          if (typeof ack === 'function') ack({ error: { code: 'RATE_LIMITED', message: 'Too many events.' } });
        },
      );
    });
    registerRooms(socket, registerPresence(socket));
  });
  return io;
}

export async function disconnectUser(orgId: string, userId: string) {
  const sockets = (await io?.in(userRoom(userId)).fetchSockets()) ?? [];
  for (const s of sockets) if (s.data.orgId === orgId) s.disconnect(true);
}

// Redis work started by socket events (presence, viewers). Closing sockets fires
// their disconnect cleanup; shutdown waits for it before Redis goes away.
const pending = new Set<Promise<unknown>>();
export function track(work: Promise<unknown>) {
  pending.add(work);
  void work.finally(() => pending.delete(work));
  return work;
}

export async function closeSockets() {
  await io?.close();
  await Promise.allSettled([...pending]);
  await Promise.all(pubsub.map((c) => c.quit()));
}
