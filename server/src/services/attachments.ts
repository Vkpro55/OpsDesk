import { open, rm } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { config } from '../config/config.js';
import { emitter } from '../jobs/emitter.js';
import { enqueue } from '../jobs/queues.js';
import { claimedType } from '../middleware/upload.js';
import { Message } from '../models/message.js';
import { Ticket } from '../models/ticket.js';
import { agentsRoom, ticketRoom } from '../sockets/rooms.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { findVisibleTicket, viewer } from './tickets.js';

export interface Upload {
  name: string;
  contentType: string;
  size: number;
  storageKey: string;
}

interface AttachmentDoc extends Upload {
  _id: unknown;
  status: string;
}

export const toUploads = (files: Express.Multer.File[] | undefined): Upload[] =>
  (files ?? []).map((f) => ({
    name: basename(f.originalname).slice(-200),
    contentType: claimedType(f.originalname)!,
    size: f.size,
    storageKey: f.filename,
  }));

export const toAttachmentDTO = (a: AttachmentDoc) => ({
  id: String(a._id),
  name: a.name,
  contentType: a.contentType,
  size: a.size,
  status: a.status,
});

export const filePath = (storageKey: string) => resolve(config.uploadDir, storageKey);

// One check job per file, after the ticket or message is saved. A failed add is
// logged, not thrown: the files are saved and the request succeeded.
// ponytail: an attachment whose job was never added stays "processing"; a sweep
// for old processing attachments would requeue them.
export async function queueAttachmentChecks(ticketId: string, messageId: string | null, attachmentIds: string[]) {
  for (const attachmentId of attachmentIds)
    await enqueue(
      'attachment-processing',
      'check',
      { ticketId, messageId, attachmentId },
      { jobId: `attachment_${attachmentId}` },
    ).catch((err) => logger.error({ err, attachmentId }, 'could not queue attachment check'));
}

// The first bytes of each allowed type. Text: no NUL byte and valid UTF-8.
const SIGNATURES: Record<string, number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
};

export function bytesMatch(contentType: string, head: Uint8Array) {
  if (contentType === 'text/plain') {
    if (head.includes(0)) return false;
    try {
      // stream: true, so a character cut at the end of the sample isn't an error.
      new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
      return true;
    } catch {
      return false;
    }
  }
  const signature = SIGNATURES[contentType];
  return !!signature && head.length >= signature.length && signature.every((b, i) => head[i] === b);
}

async function readHead(path: string, bytes = 8192) {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

// attachment-processing processor, in the ticket's org context. Idempotent:
// only an attachment still "processing" is checked and changed.
export async function checkAttachment(job: { ticketId: string; messageId: string | null; attachmentId: string }) {
  const { ticketId, messageId, attachmentId } = job;
  const Model = messageId ? Message : Ticket;
  const doc = await (messageId ? Message.findById(messageId) : Ticket.findById(ticketId));
  const attachment = (doc?.attachments as unknown as { id(id: string): AttachmentDoc | null } | undefined)?.id(
    attachmentId,
  );
  if (!doc || !attachment || attachment.status !== 'processing') return 'skipped: already checked or gone';

  const path = filePath(attachment.storageKey);
  const ok = bytesMatch(attachment.contentType, await readHead(path));
  const status = ok ? 'ready' : 'rejected';
  // updateOne on Model (Message | Ticket): one filter shape works for both.
  await (Model as typeof Message).updateOne(
    { _id: doc._id, attachments: { $elemMatch: { _id: attachmentId, status: 'processing' } } },
    { $set: { 'attachments.$.status': status } },
    { timestamps: false },
  );
  if (!ok) await rm(path, { force: true });

  const internal = messageId && (doc as InstanceType<typeof Message>).visibility === 'internal';
  emitter
    .to(internal ? agentsRoom(ticketId) : ticketRoom(ticketId))
    .emit('attachment:updated', { ticketId, messageId, attachmentId, status });
  return { status };
}

// For downloads: the viewer must be able to see the ticket, and customers never
// get a file from an internal note. Only checked files are served.
export async function findAttachment(ticketId: string, attachmentId: string) {
  const me = viewer();
  const ticket = await findVisibleTicket(ticketId, me);
  let attachment = ticket.attachments.id(attachmentId) as AttachmentDoc | null;
  if (!attachment) {
    const message = await Message.findOne({
      ticketId: ticket._id,
      'attachments._id': attachmentId,
      ...(me.role === 'customer' && { visibility: 'public' }),
    });
    attachment = (message?.attachments.id(attachmentId) as AttachmentDoc | null | undefined) ?? null;
  }
  if (!attachment) throw new AppError('ATTACHMENT_NOT_FOUND', 404, 'Attachment not found.');
  if (attachment.status !== 'ready')
    throw new AppError(
      'ATTACHMENT_NOT_READY',
      409,
      attachment.status === 'processing'
        ? 'This file is still being checked. Try again in a moment.'
        : 'This file was rejected: its contents don\u2019t match its type.',
    );
  return { name: attachment.name, contentType: attachment.contentType, path: filePath(attachment.storageKey) };
}
