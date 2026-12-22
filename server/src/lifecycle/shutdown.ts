import type { Server } from 'node:http';
import * as Sentry from '@sentry/node';
import mongoose from 'mongoose';
import { closeQueues } from '../jobs/queues.js';
import { closeSockets } from '../sockets/index.js';
import { logger } from '../utils/logger.js';
import redis from '../utils/redis.js';
import { exitIfStuck } from './forceExit.js';

let shuttingDown = false;
export const isShuttingDown = () => shuttingDown;

export async function shutdown(server: Server, signal: NodeJS.Signals) {
  if (shuttingDown) return;
  // 1. From here /health/ready answers 503, so the load balancer stops sending traffic.
  shuttingDown = true;
  logger.info({ signal }, 'API stopping, finishing in-flight requests');
  exitIfStuck('API');

  // 2. No new connections; the callback runs once in-flight requests have finished.
  const requestsDone = new Promise<Error | undefined>((resolve) => server.close(resolve));
  server.closeIdleConnections();
  // 3. Sockets: clients reconnect to another server and resync by lastSeq.
  await closeSockets();
  const err = await requestsDone;
  try {
    // 4. Connections last: in-flight requests needed them.
    await closeQueues();
    await mongoose.connection.close();
    await redis.quit();
    await Sentry.close(2000);
    logger.info('API stopped');
    process.exit(err ? 1 : 0);
  } catch (closeErr) {
    logger.error({ err: closeErr }, 'API shutdown failed');
    process.exit(1);
  }
}
