import { Emitter } from '@socket.io/redis-emitter';
import { io } from '../sockets/index.js';
import redis from '../utils/redis.js';

// The worker holds no socket connections. It publishes through Redis on the
// same channel the API servers' adapter listens to, and they deliver to browsers.
export const emitter = new Emitter(redis);

// For code that runs in both processes: the API's own io when there is one,
// else (in the worker) the Redis emitter.
// ponytail: ticket events (sockets/emit.ts) still go through io only; move them
// here when the worker first changes tickets (6.6 autoclose).
export function emitToRoom(room: string, event: string, payload: unknown) {
  if (io) io.to(room).emit(event, payload);
  else emitter.to(room).emit(event, payload);
}
