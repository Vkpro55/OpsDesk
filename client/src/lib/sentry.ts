import * as Sentry from '@sentry/react'
import type { ErrorEvent, EventHint, ExhaustiveDataCollection } from '@sentry/react'
import { ApiError } from './api'

// Invite links carry their token in the path.
const redactTokens = (url: string) => url.replace(/\/invites?\/[^/?#]+/g, '/invite/[token]')

// Method and URL only; an API error also brings the server's requestId, so the event
// leads to the server's logs.
export function scrubEvent(event: ErrorEvent, hint: EventHint) {
  if (event.request) event.request = { url: event.request.url && redactTokens(event.request.url) }
  for (const crumb of event.breadcrumbs ?? []) {
    for (const key of ['url', 'from', 'to'] as const) {
      const value = crumb.data?.[key]
      if (typeof value === 'string') crumb.data![key] = redactTokens(value)
    }
  }
  if (hint.originalException instanceof ApiError && hint.originalException.requestId) {
    event.tags = { ...event.tags, requestId: hint.originalException.requestId }
  }
  return event
}

// Built in only when VITE_SENTRY_DSN is set at build time.
const dsn = import.meta.env.VITE_SENTRY_DSN
if (dsn) {
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    beforeSend: scrubEvent,
    // Nothing a user typed: no bodies, headers, cookies or query strings.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 5,
    } satisfies ExhaustiveDataCollection,
  })
}

// Only ids: no names or emails.
export function setErrorUser(session: { user: { id: string }; org: { id: string } } | null) {
  Sentry.setUser(session && { id: session.user.id })
  Sentry.setTag('orgId', session?.org.id)
}

export const reportUncaught = Sentry.reactErrorHandler()
