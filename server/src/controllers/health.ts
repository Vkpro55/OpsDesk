import type { Connection } from 'mongoose';
import type { Redis } from 'ioredis';
import type { Request, Response } from 'express';
import { countWorkers } from '../services/jobs.js';

// Ready depends on MongoDB and Redis only: the API serves requests with no worker
// running, so `workers` (live job worker processes) is reported, not required.
export function readinessHandler(
  dbConnection: Connection,
  redisConnection: Redis,
) {
  return async (req: Request, res: Response) => {
    try {
      await dbConnection.db!.admin().ping();
      await redisConnection.ping();
      res.status(200).json({ status: 'ok', workers: await countWorkers() });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  };
}
