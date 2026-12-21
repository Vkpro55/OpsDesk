import { Redis } from 'ioredis';
import { config } from '../config/config.js';

// Test files queue jobs (notification emails, webhooks) that no worker runs:
// drop their Redis keys once every file has finished.
export async function teardown() {
  const redis = new Redis({ host: config.redisHost, port: config.redisPort });
  const keys = await redis.keys('bull-test-*');
  if (keys.length) await redis.del(...keys);
  await redis.quit();
}
