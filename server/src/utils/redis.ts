import { Redis } from 'ioredis';
import { config } from '../config/config.js';

const redis = new Redis({
  host: config.redisHost,
  port: config.redisPort,
  retryStrategy: () => 5000,
  enableOfflineQueue: false,
});

redis.on('error', (err) => {
  console.error('Redis error ', err);
});

redis.on('connect', () => {
  console.log('Redis connected successfully');
});

// Every key matching a pattern, with SCAN (KEYS would block Redis while it searches).
// ponytail: SCAN walks the whole keyspace; fine at this size. Per-org sets if
// presence or analytics lookups ever show up in latency.
export async function scanKeys(match: string) {
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', match, 'COUNT', 500);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  return keys;
}

export default redis;
