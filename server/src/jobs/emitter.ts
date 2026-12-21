import { Emitter } from '@socket.io/redis-emitter';
import { io } from '../sockets/index.js';
import redis from '../utils/redis.js';

// The worker holds no socket connections. It publishes through Redis on the
// same channel the API servers' adapter listens to, and they deliver to browsers.
export const emitter = new Emitter(redis);

let inWorker = false;
export const useWorkerEmitter = () => {
  inWorker = true;
};

// Who sends socket events: the API's own io, or the Redis emitter in the worker.
// Elsewhere (tests without a socket server) nothing: ticket views aren't built.
export const socketServer = () => io ?? (inWorker ? emitter : null);

// For code that runs in both processes: the API's own io when there is one,
// else the Redis emitter.
export function emitToRoom(room: string, event: string, payload: unknown) {
  if (io) io.to(room).emit(event, payload);
  else emitter.to(room).emit(event, payload);
}
