import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { config } from '../config/config.js';
import { runAs } from '../middleware/requestContext.js';
import { Counter } from '../models/counter.js';
import { Message } from '../models/message.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';

const orgA = new Types.ObjectId().toString();
const orgB = new Types.ObjectId().toString();
const user = new Types.ObjectId();

const asA = <T>(fn: () => Promise<T>) => runAs({ orgId: orgA }, fn);
const asB = <T>(fn: () => Promise<T>) => runAs({ orgId: orgB }, fn);

const newTicket = (number: number) => ({
  number,
  subject: 'Login broken',
  description: 'Cannot sign in',
  category: 'general',
  requesterId: user,
});

beforeAll(async () => {
  await mongoose.connect(config.mongoUrl, { dbName: 'opsdesk_test_tickets' });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Ticket.init(),
    Message.init(),
    TicketEvent.init(),
    Counter.init(),
  ]);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

it('Org B cannot read, change or write into Org A tickets and messages', async () => {
  const ticket = await asA(() => Ticket.create(newTicket(1000)));
  await asA(() =>
    Message.create({
      ticketId: ticket._id,
      authorId: user,
      body: 'Internal: VIP customer',
      visibility: 'internal',
    }),
  );

  await asB(async () => {
    expect(await Ticket.findById(ticket._id)).toBeNull();
    expect(await Ticket.countDocuments()).toBe(0);
    expect(await Ticket.aggregate([{ $match: {} }])).toEqual([]);
    expect(await Message.find({ ticketId: ticket._id })).toEqual([]);

    const upd = await Ticket.updateOne({ _id: ticket._id }, { subject: 'x' });
    expect(upd.matchedCount).toBe(0);
    const del = await Message.deleteMany({ ticketId: ticket._id });
    expect(del.deletedCount).toBe(0);

    // orgId is added by the tenant plugin, which Mongoose's inferred types can't see.
    await expect(
      Message.create({
        orgId: orgA,
        ticketId: ticket._id,
        authorId: user,
        body: 'sneaky',
        visibility: 'public',
      } as never),
    ).rejects.toThrow(/Cross-tenant/);
  });

  const stillThere = await asA(async () => ({
    ticket: await Ticket.findById(ticket._id),
    messages: await Message.countDocuments({ ticketId: ticket._id }),
  }));
  expect(stillThere.ticket!.subject).toBe('Login broken');
  expect(stillThere.messages).toBe(1);
});

// T-002: a cursor got the plugin's orgId as an uncast string and matched nothing.
it('a cursor sees its own org\'s tickets and none of another org\'s', async () => {
  await asA(() => Ticket.create(newTicket(3000)));
  await asB(() => Ticket.create(newTicket(3000)));
  const viaCursor = (as: typeof asA) =>
    as(async () => {
      const numbers: number[] = [];
      for await (const t of Ticket.find({ number: 3000 }).lean().cursor()) numbers.push(t.number);
      return numbers;
    });
  expect(await viaCursor(asA)).toEqual([3000]);
  expect(await viaCursor(asB)).toEqual([3000]);
  const all = await asA(async () => {
    const orgs = new Set<string>();
    for await (const t of Ticket.find().cursor()) orgs.add(String(t.get('orgId')));
    return [...orgs];
  });
  expect(all).toEqual([orgA]);
});

it('ticket numbers are unique per org, not globally', async () => {
  await asA(() => Ticket.create(newTicket(2000)));
  await expect(asA(() => Ticket.create(newTicket(2000)))).rejects.toThrow(
    /duplicate key/,
  );
  await expect(asB(() => Ticket.create(newTicket(2000)))).resolves.toBeTruthy();
});

it('two events cannot claim the same seq on one ticket', async () => {
  const event = {
    ticketId: new Types.ObjectId(),
    seq: 1,
    type: 'status_changed',
    visibility: 'public' as const,
  };
  await asA(() => TicketEvent.create(event));
  await expect(asA(() => TicketEvent.create(event))).rejects.toThrow(
    /duplicate key/,
  );
});

it('each org counts on its own counter', async () => {
  const next = () =>
    Counter.findOneAndUpdate(
      { key: 'ticketNumber' },
      { $inc: { value: 1 } },
      { upsert: true, returnDocument: 'after' },
    ).exec();
  await asA(next);
  const a = await asA(next);
  const b = await asB(next);
  expect([a!.value, b!.value]).toEqual([2, 1]);
});

it('a message must say whether it is public or internal', async () => {
  await expect(
    asA(() =>
      Message.create({ ticketId: new Types.ObjectId(), authorId: user, body: 'hi' }),
    ),
  ).rejects.toThrow(/visibility/);
});
