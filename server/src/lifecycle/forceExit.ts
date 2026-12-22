import { logger } from '../utils/logger.js';

// The host kills the process this long after SIGTERM (compose: stop_grace_period 30 s).
// Exit on our own a little before, so the logs say why.
export const FORCE_EXIT_MS = 25_000;

export function exitIfStuck(name: 'API' | 'worker') {
  setTimeout(() => {
    logger.error({ ms: FORCE_EXIT_MS }, `${name} shutdown took too long, forcing exit`);
    process.exit(1);
  }, FORCE_EXIT_MS).unref();
}
