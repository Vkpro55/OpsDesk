import { defineConfig } from '@playwright/test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const E2E_MONGO_URL =
  process.env.E2E_MONGO_URL ??
  'mongodb://admin:password123@localhost:27017/opsdesk_e2e?authSource=admin&directConnection=true'

const serverEnv = {
  ...(process.env as Record<string, string>),
  NODE_ENV: 'test',
  MONGO_URL: E2E_MONGO_URL,
  UPLOAD_DIR: join(tmpdir(), 'opsdesk-e2e-uploads'),
}

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:5173',
    channel: 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      name: 'api',
      command: 'npx tsx src/server.ts',
      cwd: '../server',
      env: serverEnv,
      url: 'http://localhost:4000/api/v1/health/live',
      reuseExistingServer: false,
    },
    {
      name: 'worker',
      command: 'npx tsx src/worker.ts',
      cwd: '../server',
      env: serverEnv,
      wait: { stdout: /worker started/ },
      stdout: 'pipe',
    },
    {
      name: 'client',
      command: 'npm run dev -- --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
    },
  ],
})
