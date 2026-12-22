import { isAbsolute } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('a relative UPLOAD_DIR becomes absolute, so res.sendFile can serve exports (T-006)', async () => {
  vi.stubEnv('UPLOAD_DIR', 'uploads');
  vi.resetModules();
  const { config } = await import('../config/config.js');
  expect(isAbsolute(config.uploadDir)).toBe(true);
});
