import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';
import { getContext } from '../middleware/requestContext.js';

// Tagged with the request context, so a Sentry error leads straight to its log lines
// (same requestId). Does nothing when Sentry isn't initialized.
export function captureError(err: unknown, tags: Record<string, string> = {}) {
  const { requestId, orgId, userId } = getContext() ?? {};
  Sentry.captureException(err, {
    tags: { requestId, orgId, ...tags },
    user: userId ? { id: userId } : undefined,
  });
}

// Invite and reset links carry their token in the path.
const redactTokens = (url: string) => url.replace(/\/invites?\/[^/?#]+/g, '/invites/[token]');

// Never send bodies (passwords, message text), cookies, auth headers or query strings.
export function scrubEvent(event: ErrorEvent) {
  if (event.request) {
    const { method, url } = event.request;
    event.request = { method, url: url && redactTokens(url) };
  }
  for (const crumb of event.breadcrumbs ?? []) {
    if (typeof crumb.data?.url === 'string') crumb.data.url = redactTokens(crumb.data.url);
  }
  return event;
}
