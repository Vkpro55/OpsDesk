import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// docs/api.md must list every route the app mounts and every error code it can send.
const src = join(import.meta.dirname, '..');
const read = (...p: string[]) => readFileSync(join(src, ...p), 'utf8');
const doc = read('..', '..', 'docs', 'api.md');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === 'tests' || e.name === 'scripts' ? [] : sourceFiles(join(dir, e.name));
    return e.name.endsWith('.ts') ? [join(dir, e.name)] : [];
  });
}

it('every route is in docs/api.md', () => {
  const mounts = new Map(
    [...read('app.ts').matchAll(/app\.use\('\/api\/v1([^']*)', (\w+)\)/g)].map((m) => [m[2], m[1]]),
  );
  const routes = readdirSync(join(src, 'routes')).flatMap((file) =>
    [...read('routes', file).matchAll(/(\w+Router)\.(get|post|patch|put|delete)\(\s*'([^']*)'/g)].map(
      ([, router, method, path]) => `${method.toUpperCase()} ${mounts.get(router)}${path === '/' ? '' : path}`,
    ),
  );
  expect(routes.length).toBeGreaterThan(40);
  const missing = routes.filter((r) => {
    const [method, path] = r.split(' ');
    return !new RegExp(`\\| ${method} \\| \`${path.replaceAll('/', '\\/')}[\`?]`).test(doc);
  });
  expect(missing).toEqual([]);
});

it('every error code is in the error table', () => {
  const codes = new Set(['INTERNAL_ERROR']);
  for (const file of sourceFiles(src)) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:AppError\(\s*|code: )'([A-Z_]+)'/g)) codes.add(m[1]);
  }
  expect(codes.size).toBeGreaterThan(40);
  const table = doc.slice(doc.indexOf('## Errors'));
  expect([...codes].filter((c) => !table.includes(`| \`${c}\` |`))).toEqual([]);
});
