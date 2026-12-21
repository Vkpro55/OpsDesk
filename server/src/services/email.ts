import { logger } from '../utils/logger.js';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const page = (lines: string[], link: string, action: string) => ({
  text: [...lines, '', `${action}: ${link}`].join('\n'),
  html: `${lines.map((l) => `<p>${escape(l)}</p>`).join('')}<p><a href="${escape(link)}">${escape(action)}</a></p>`,
});

// Plain functions: data in, subject + text + HTML out.
export const templates = {
  invite: (d: { orgName: string; inviterName: string; role: string; link: string; expiresAt: Date }) => ({
    subject: `${d.inviterName} invited you to ${d.orgName} on OpsDesk`,
    ...page(
      [
        `${d.inviterName} invited you to join ${d.orgName} on OpsDesk as ${d.role === 'agent' || d.role === 'owner' ? 'an' : 'a'} ${d.role}.`,
        `The link works once and expires on ${d.expiresAt.toUTCString()}.`,
      ],
      d.link,
      'Accept the invite',
    ),
  }),
  digest: (d: { name: string; open: number; atRisk: number; breached: number; link: string }) => ({
    subject: `Your tickets today: ${d.open} open${d.breached ? `, ${d.breached} breached` : ''}`,
    ...page(
      [`Good morning ${d.name}.`, `Open: ${d.open} · SLA at risk: ${d.atRisk} · Breached: ${d.breached}`],
      d.link,
      'Open my tickets',
    ),
  }),
  notification: (d: { title: string; ticketLine: string; link: string }) => ({
    subject: d.title,
    ...page([d.title, d.ticketLine], d.link, 'Open the ticket'),
  }),
};

type Templates = typeof templates;

// The one way the app sends email; only processors call it. It throws on a
// provider error (5xx, 429, timeout) so BullMQ retries: never catch and ignore.
// ponytail: no provider is chosen yet (Resend or Mailtrap, the owner's call), so
// every environment logs the email instead. The provider call goes here.
export async function sendEmail<T extends keyof Templates>(email: {
  to: string;
  template: T;
  data: Parameters<Templates[T]>[0];
}) {
  const { subject, text } = templates[email.template](email.data as never);
  logger.info({ to: email.to, template: email.template, subject, text }, 'email logged (no provider configured)');
}
