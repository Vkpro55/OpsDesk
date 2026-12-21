import type { DefaultEventsMap, ExtendedError, Socket } from 'socket.io';
import { activeRole, verifyAccessToken } from '../middleware/auth.js';
import type { Role } from '../models/membership.js';
import { User } from '../models/user.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface SocketData {
  userId: string;
  orgId: string;
  role: Role;
  name: string;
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
    const role = await activeRole(orgId, userId);
    const user = await User.findById(userId).select('name');
    socket.data = { userId, orgId, role, name: user?.name ?? '' };
    next();
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err }, 'socket auth failed');
    next(new Error('UNAUTHENTICATED'));
  }
}
