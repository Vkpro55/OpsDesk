import type { Role } from '../models/membership.js';

export interface Viewer {
  userId: string;
  role: Role;
}

// Agents see every ticket in their org (ADR-020). Customers see only their own.
export const canViewTicket = (viewer: Viewer, ticket: { requesterId: unknown }) =>
  viewer.role !== 'customer' || String(ticket.requesterId) === viewer.userId;

export const canEditTicket = canViewTicket;
