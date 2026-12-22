import { createWriteStream } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Types, type QueryFilter } from 'mongoose';
import { config } from '../config/config.js';
import { emitToRoom } from '../jobs/emitter.js';
import { enqueue } from '../jobs/queues.js';
import { Notification } from '../models/notification.js';
import { Report } from '../models/report.js';
import { Ticket } from '../models/ticket.js';
import { User } from '../models/user.js';
import { userRoom } from '../sockets/rooms.js';
import { AppError } from '../utils/errors.js';
import { toNotificationDTO } from './notifications.js';
import type { TicketStatus } from './ticketStateMachine.js';
import { viewer } from './tickets.js';

export interface ExportFilters {
  status?: TicketStatus[];
  assignee?: 'me' | 'none';
  requester?: string;
}

type TicketDoc = InstanceType<typeof Ticket>;

const BATCH = 500;
const reportPath = (id: string) => join(config.uploadDir, 'reports', `${id}.csv`);

// Returns at once: the job gets the report id; the filters stay in the record.
export async function requestTicketExport(filters: ExportFilters) {
  const me = viewer();
  const report = await Report.create({ requestedBy: me.userId, filters });
  await enqueue('report-generation', 'tickets-csv', { reportId: report.id as string }, { jobId: `report_${report.id}` });
  return { id: report.id as string, status: report.status };
}

// One CSV cell. Quoted always; a leading = + - @ (or tab/CR) gets a ' so a
// spreadsheet shows it as text instead of running it as a formula.
export function csvCell(value: unknown) {
  let s = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const HEADER = ['Number', 'Subject', 'Status', 'Priority', 'Category', 'Tags', 'Requester', 'Assignee', 'Created', 'Updated', 'Last activity'];

// Rows straight from a cursor, 500 at a time, so 100k tickets never sit in memory.
// Names are looked up once per batch for the people not seen yet.
async function* csvLines(filter: QueryFilter<TicketDoc>, counter: { rows: number }) {
  yield `${HEADER.map(csvCell).join(',')}\r\n`;
  const names = new Map<string, string>();
  const cursor = Ticket.find(filter).sort({ number: 1 }).lean().cursor({ batchSize: BATCH });
  let batch: TicketDoc[] = [];
  const flush = async () => {
    const missing = new Set(
      batch.flatMap((t) => [t.requesterId, t.assigneeId].filter(Boolean).map(String)).filter((id) => !names.has(id)),
    );
    if (missing.size)
      for (const u of await User.find({ _id: { $in: [...missing] } }).select('name').lean()) names.set(String(u._id), u.name);
    const nameOf = (id: unknown) => (id ? (names.get(String(id)) ?? '') : '');
    const out = batch
      .map((t) =>
        [
          t.number,
          t.subject,
          t.status,
          t.priority,
          t.category,
          t.tags.join(' '),
          nameOf(t.requesterId),
          nameOf(t.assigneeId),
          t.createdAt,
          t.updatedAt,
          t.lastActivityAt,
        ]
          .map(csvCell)
          .join(','),
      )
      .join('\r\n');
    counter.rows += batch.length;
    batch = [];
    return `${out}\r\n`;
  };
  for await (const t of cursor) {
    batch.push(t as TicketDoc);
    if (batch.length === BATCH) yield await flush();
  }
  if (batch.length) yield await flush();
}

// report-generation processor, in the report's org context. Idempotent: the
// file is rebuilt into a temp file and renamed; "ready" and the notification
// are each done once.
export async function generateTicketCsv(reportId: string) {
  const report = await Report.findById(reportId);
  if (!report) return 'skipped: report expired';

  if (report.status === 'pending') {
    const { status, assignee, requester } = report.filters!;
    const filter: QueryFilter<TicketDoc> = {};
    if (status?.length) filter.status = { $in: status };
    if (assignee) filter.assigneeId = assignee === 'me' ? report.requestedBy : null;
    if (requester) filter.requesterId = requester;

    const path = reportPath(reportId);
    await mkdir(join(config.uploadDir, 'reports'), { recursive: true });
    const counter = { rows: 0 };
    await pipeline(Readable.from(csvLines(filter, counter)), createWriteStream(`${path}.tmp`));
    await rename(`${path}.tmp`, path);
    report.status = 'ready';
    report.rowCount = counter.rows;
    await report.save();
  }

  if (!report.notifiedAt) {
    const n = await Notification.create({
      userId: report.requestedBy,
      type: 'report_ready',
      data: { reportId: report._id, rowCount: report.rowCount },
    });
    emitToRoom(userRoom(String(report.get('orgId')), String(report.requestedBy)), 'notification:created', { notification: toNotificationDTO(n) });
    report.notifiedAt = new Date();
    await report.save();
  }
  return { rows: report.rowCount };
}

// Only the person who asked for an export can download it.
export async function findReportFile(id: string) {
  const me = viewer();
  const report = await Report.findOne({ _id: id, requestedBy: new Types.ObjectId(me.userId) });
  if (!report) throw new AppError('REPORT_NOT_FOUND', 404, 'Export not found. Exports are kept for 7 days.');
  if (report.status !== 'ready') throw new AppError('REPORT_NOT_READY', 409, 'This export is still being made.');
  const day = report.createdAt.toISOString().slice(0, 10);
  return { path: reportPath(id), name: `tickets-${day}.csv` };
}
