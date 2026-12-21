import redis, { scanKeys } from '../utils/redis.js';

export type Presence = 'online' | 'away' | 'offline';

// One key per socket, so a user with two tabs stays online until both close.
// Keys expire after 60s unless the socket's server refreshes them (every 25s):
// if a server dies, its users go offline within a minute on their own.
export const PRESENCE_TTL_SECONDS = 60;
export const presenceKey = (orgId: string, userId: string, socketId: string) =>
  `presence:${orgId}:${userId}:${socketId}`;


// userId -> online | away for everyone with a live socket in the org. Online
// wins: one active tab is enough.
export async function orgPresence(orgId: string) {
  const keys = await scanKeys(`presence:${orgId}:*`);
  const values = keys.length ? await redis.mget(keys) : [];
  const result: Record<string, Exclude<Presence, 'offline'>> = {};
  keys.forEach((key, i) => {
    const userId = key.split(':')[2]!;
    const value = values[i];
    if (value === 'online') result[userId] = 'online';
    else if (value === 'away' && !result[userId]) result[userId] = 'away';
  });
  return result;
}

export async function userPresence(orgId: string, userId: string): Promise<Presence> {
  const keys = await scanKeys(`presence:${orgId}:${userId}:*`);
  const values = keys.length ? await redis.mget(keys) : [];
  if (values.includes('online')) return 'online';
  return values.includes('away') ? 'away' : 'offline';
}

export async function onlineUserIds(orgId: string) {
  return Object.entries(await orgPresence(orgId))
    .filter(([, status]) => status === 'online')
    .map(([userId]) => userId);
}
