import type { DefaultEventsMap, ExtendedError, Socket } from 'socket.io';
import { activeRole, verifyAccessToken } from '../middleware/auth.js';
import type { Role } from '../models/membership.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface SocketData {
  userId: string;
  orgId: string;
  role: Role;
}

export type AppSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>;

export async function socketAuth(
  socket: AppSocket,
  next: (err?: ExtendedError) => void,
) {
  try {
    const token = socket.handshake.auth.token;
    const { userId, orgId } = verifyAccessToken(
      typeof token === 'string' ? token : '',
    );
    socket.data = { userId, orgId, role: await activeRole(orgId, userId) };
    next();
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err }, 'socket auth failed');
    next(new Error('UNAUTHENTICATED'));
  }
}
