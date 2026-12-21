import { setTimeout as sleep } from 'node:timers/promises';
import type { Job } from 'bullmq';
import { precomputeAnalytics } from '../../services/analytics.js';
import { checkAttachment } from '../../services/attachments.js';
import { emailInvite } from '../../services/invites.js';
import { emailNotification } from '../../services/notifications.js';
import { generateTicketCsv } from '../../services/reports.js';
import {
  autoCloseStaleTickets,
  checkSlaClocks,
  emailDigest,
  queueDailyDigests,
  removeOldReportFiles,
} from '../../services/scheduled.js';
import { deliverWebhook } from '../../services/webhooks.js';
import { logger } from '../../utils/logger.js';
import type { JobContext, QueueName } from '../queues.js';

export type Processor = (job: Job<JobContext & Record<string, unknown>>) => Promise<unknown>;

// queue → job name → processor. Processors must be idempotent: a retry, or a
// job taken over after a stalled worker, runs the same job again.
export type Processors = Partial<Record<QueueName, Record<string, Processor>>>;

// Development check for the worker: sleeps, so a shutdown can be tried mid-job.
const devSleep: Processor = async (job) => {
  const ms = Number(job.data.ms ?? 5000);
  logger.info({ ms }, 'dev.sleep started');
  await sleep(ms);
  logger.info('dev.sleep finished');
  return { slept: ms };
};

export const processors: Processors = {
  // Made by the schedulers in jobs/schedules.ts.
  scheduled: {
    autoclose: () => autoCloseStaleTickets(),
    'sla-check': () => checkSlaClocks(),
    digest: () => queueDailyDigests(),
    'report-cleanup': () => removeOldReportFiles(),
    analytics: () => precomputeAnalytics(),
  },
  'attachment-processing': {
    check: (job) =>
      checkAttachment(job.data as unknown as { ticketId: string; messageId: string | null; attachmentId: string }),
  },
  'email-notifications': {
    invite: (job) => emailInvite(job.data.inviteId as string),
    notification: (job) => emailNotification(job.data.notificationId as string),
    digest: (job) => emailDigest(job.data as unknown as Parameters<typeof emailDigest>[0]),
  },
  // The job id (webhook_<eventId>) is the delivery id: the same on every retry,
  // so a receiver can drop repeats.
  'webhook-delivery': { 'ticket-event': (job) => deliverWebhook(job.data.eventId as string, job.id!) },
  'report-generation': {
    'dev.sleep': devSleep,
    'tickets-csv': (job) => generateTicketCsv(job.data.reportId as string),
  },
};
