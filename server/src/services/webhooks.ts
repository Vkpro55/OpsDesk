import { createHmac } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { UnrecoverableError } from 'bullmq';
import { config } from '../config/config.js';
import { enqueue } from '../jobs/queues.js';
import { Organization } from '../models/organization.js';
import { Ticket } from '../models/ticket.js';
import { TicketEvent } from '../models/ticketEvent.js';
import { logger } from '../utils/logger.js';
import type { EventDoc } from './messages.js';
import type { TicketDoc } from './tickets.js';

export const WEBHOOK_TIMEOUT_MS = 10_000;

// Lets the receiver check the body came from us: HMAC-SHA256 of the exact body.
export const signature = (body: string, secret: string) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

// One job per ticket event, after the change commits. The id makes a repeat a no-op.
// ponytail: a crash between commit and this add loses that delivery; an outbox
// collection written in the transaction would close the gap.
export async function enqueueWebhooks(ticket: TicketDoc, events: EventDoc[]) {
  const org = await Organization.findById(ticket.get('orgId')).select('settings.webhookUrl');
  if (!org?.settings?.webhookUrl) return;
  await Promise.all(
    events.map((e) =>
      enqueue('webhook-delivery', 'ticket-event', { eventId: e.id as string }, { jobId: `webhook_${e.id}` }),
    ),
  );
}

export function enqueueWebhooksSafely(ticket: TicketDoc, events: EventDoc[]) {
  return enqueueWebhooks(ticket, events).catch((err) =>
    logger.error({ err, ticketId: ticket.id }, 'could not queue webhooks'),
  );
}

// Private, loopback, link-local (cloud metadata) and other internal ranges. In
// production a webhook may only reach the public internet (no SSRF).
const internal = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
] as const)
  internal.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  internal.addSubnet(net, prefix, 'ipv6');

export function isInternalAddress(address: string) {
  const v4 = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (v4) return internal.check(v4, 'ipv4');
  return internal.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

// Checks every address the name resolves to, at connect time, so a DNS answer
// can't swap in an internal address after a separate check.
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 4);
    const blocked = addresses.find((a) => isInternalAddress(a.address));
    if (blocked) return callback(new Error(`${hostname} resolves to an internal address`), '', 4);
    if (options.all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

// node:http rather than fetch: it doesn't follow redirects (which could point
// inside) and takes a lookup hook. Resolves with the status code.
export function postJson(url: string, body: string, headers: Record<string, string>): Promise<number> {
  const target = new URL(url);
  const guard = config.nodeEnv === 'production';
  const host = target.hostname.replace(/^\[|\]$/g, '');
  if (guard && isIP(host) && isInternalAddress(host))
    return Promise.reject(new Error(`${host} is an internal address`));
  return new Promise((resolve, reject) => {
    const req = (target.protocol === 'https:' ? https : http).request(
      target,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'OpsDesk-Webhooks/1',
          ...headers,
        },
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        ...(guard && { lookup: publicOnlyLookup }),
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

// Webhook processor, in the event's org context. The URL and secret are read
// now, so a change in settings applies to deliveries still waiting. Any non-2xx
// answer, a timeout or a network error throws, and BullMQ retries.
export async function deliverWebhook(eventId: string, deliveryId: string) {
  const event = await TicketEvent.findById(eventId);
  if (!event) throw new UnrecoverableError('The ticket event expired or was deleted.');
  const [org, ticket] = await Promise.all([
    Organization.findById(event.get('orgId')).select('settings.webhookUrl settings.webhookSecret'),
    Ticket.findById(event.ticketId).select('number'),
  ]);
  const { webhookUrl, webhookSecret } = org?.settings ?? {};
  if (!webhookUrl || !webhookSecret) return 'skipped: webhook turned off';

  const body = JSON.stringify({
    id: event.id as string,
    type: event.type,
    createdAt: event.createdAt,
    ticket: { id: String(event.ticketId), number: ticket?.number ?? null },
    seq: event.seq,
    visibility: event.visibility,
    actorId: event.actorId ? String(event.actorId) : null,
    payload: event.payload,
  });
  const status = await postJson(webhookUrl, body, {
    'X-OpsDesk-Signature': signature(body, webhookSecret),
    'X-OpsDesk-Event': event.type,
    'X-OpsDesk-Delivery': deliveryId,
  });
  if (status < 200 || status >= 300) throw new Error(`The webhook answered ${status}.`);
  return { status };
}
