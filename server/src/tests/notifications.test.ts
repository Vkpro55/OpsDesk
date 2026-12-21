import { expect, it } from 'vitest';
import { notificationsFor } from '../services/notifications.js';

const ticket = { requesterId: 'alice', assigneeId: 'neha' };
const ev = (type: string, payload: object, actorId: string | null, visibility = 'public') => ({
  type,
  payload,
  actorId,
  visibility,
});

it('auto-assignment notifies the assignee without naming the requester as the assigner', () => {
  expect(
    notificationsFor(ticket, [ev('assignment.changed', { to: 'neha', auto: 'least_loaded' }, 'alice')]),
  ).toEqual([{ userId: 'neha', type: 'assigned', actorId: null }]);
});

it('only the requester’s public replies notify the assignee; mentions are counted once', () => {
  expect(notificationsFor(ticket, [ev('message.created', {}, 'rahul')])).toEqual([]);
  expect(notificationsFor(ticket, [ev('message.created', {}, 'alice', 'internal')])).toEqual([]);
  expect(notificationsFor({ requesterId: 'alice' }, [ev('message.created', {}, 'alice')])).toEqual([]);
  expect(
    notificationsFor(ticket, [ev('message.created', { mentions: ['neha', 'neha'] }, 'rahul', 'internal')]),
  ).toEqual([{ userId: 'neha', type: 'mentioned', actorId: 'rahul' }]);
});

it('unassigning notifies nobody', () => {
  expect(notificationsFor(ticket, [ev('assignment.changed', { to: null }, 'rahul')])).toEqual([]);
});
