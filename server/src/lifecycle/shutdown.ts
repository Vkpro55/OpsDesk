import type { Server } from 'node:http';
import * as Sentry from '@sentry/node';
import mongoose from 'mongoose';
import { closeQueues } from '../jobs/queues.js';
import { closeSockets } from '../sockets/index.js';
import redis from '../utils/redis.js';

let shuttingDown = false;

async function shutdown(server: Server, signal: NodeJS.Signals) {
  if (shuttingDown) {
    console.log(`Shutdown already in progress. Ignoring signal: ${signal}`);
    return;
  }

  shuttingDown = true;

  server.close(async (err) => {
    try {
      await closeQueues();
      await mongoose.connection.close();
      await redis.quit();
      await Sentry.close(2000);
      process.exit(err ? 1 : 0);
    } catch {
      process.exit(1);
    }
  });

  await closeSockets();
  server.closeIdleConnections();
}

export { shutdown };
