import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';
dotenv.config();

export const config: Readonly<{
  nodeEnv: string;
  port: number;
  mongoUrl: string;
  jwtSecret: string;
  clientUrl: string;
  redisHost: string;
  redisPort: number;
  googleClientId: string;
  uploadDir: string;
  trustProxy: number;
  sentryDsn: string;
  sentryEnvironment: string;
}> = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  mongoUrl: process.env.MONGO_URL ?? 'mongodb://localhost:27017/opsdesk',
  jwtSecret: process.env.JWT_SECRET ?? 'opsdesk-secret-key@123',
  clientUrl: process.env.CLIENT_URL ?? 'http://localhost:5173',
  redisHost: process.env.REDIS_HOST ?? 'localhost',
  redisPort: Number(process.env.REDIS_PORT ?? 6379),
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  // Attachments and exports on local disk (ADR-021). The API and the worker must share it.
  // Absolute: res.sendFile refuses a relative path (T-006).
  uploadDir: resolve(
    process.env.UPLOAD_DIR ??
      (process.env.NODE_ENV === 'test'
        ? join(tmpdir(), `opsdesk-test-uploads-${process.env.VITEST_POOL_ID ?? 0}`)
        : 'uploads'),
  ),
  // Proxies in front of the API (nginx = 1), so req.ip is the client's address, not the proxy's.
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  // Error tracking is off without it.
  sentryDsn: process.env.SENTRY_DSN ?? '',
  // The dev and production stacks both run NODE_ENV=production; this tells their events apart.
  sentryEnvironment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
};
