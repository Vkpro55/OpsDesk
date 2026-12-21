import { Emitter } from '@socket.io/redis-emitter';
import redis from '../utils/redis.js';

// The worker holds no socket connections. It publishes through Redis on the
// same channel the API servers' adapter listens to, and they deliver to browsers.
// ponytail: processors call emitter.to(room).emit(...) themselves; services that
// emit through `io` (tickets, notifications) send nothing when run in the worker.
// Route them through one helper when the worker first changes tickets (M7).
export const emitter = new Emitter(redis);
