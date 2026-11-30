import type { NextFunction, Request, Response } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Role } from '../models/membership.js';

export interface Ctx {
  requestId: string;
  orgId?: string;
  userId?: string;
  role?: Role;
}

export const asyncLocalStorage = new AsyncLocalStorage<Ctx>();
export const getContext = () => asyncLocalStorage.getStore();

export const runAs = <T>(ctx: Partial<Ctx>, fn: () => T): T =>
  asyncLocalStorage.run({ ...getContext()!, ...ctx }, fn);

export function requestContext(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const requestId = req.header('x-request-id') ?? crypto.randomUUID();
  res.setHeader('x-request-id', requestId);
  asyncLocalStorage.run({ requestId }, next);
}
