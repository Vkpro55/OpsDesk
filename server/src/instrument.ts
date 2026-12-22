import * as Sentry from '@sentry/node';
import type { ExhaustiveDataCollection } from '@sentry/node';
import { config } from './config/config.js';
import { scrubEvent } from './utils/sentry.js';

// First import of server.ts and worker.ts. No SENTRY_DSN, no Sentry.
// ponytail: errors only, no tracing; auto-instrumenting Express/Mongo spans in ESM
// needs `node --import ./dist/instrument.js`, add it if performance tracing is wanted.
if (config.sentryDsn) {
  Sentry.init({
    dsn: config.sentryDsn,
    environment: config.sentryEnvironment,
    beforeSend: scrubEvent,
    // Our error handler reports instead (captureError): it knows a ZodError or a
    // 4xx AppError is expected, and it tags the event with requestId and orgId.
    integrations: [Sentry.expressIntegration({ shouldHandleError: false })],
    // Nothing a user typed or sent: no bodies, headers, cookies, query strings,
    // job arguments or local variables. Exhaustive, so an SDK update that adds a
    // category fails the build until someone decides on it.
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
  });
}
