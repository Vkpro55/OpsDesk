import { afterEach, expect, it, vi } from 'vitest'
import { get, setAccessToken } from './api'

const bearer = (call: unknown[]) => new Headers((call[1] as RequestInit).headers).get('Authorization')

afterEach(() => {
  vi.unstubAllGlobals()
  setAccessToken(null)
})

it('an expired token is refreshed once, even for parallel requests, then each request is retried', async () => {
  setAccessToken('old')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/auth/refresh') return Response.json({ accessToken: 'new' })
      const ok = new Headers(init.headers).get('Authorization') === 'Bearer new'
      return ok ? Response.json({ ok: true }) : Response.json({}, { status: 401 })
    }),
  )

  await expect(Promise.all([get('/me'), get('/members')])).resolves.toEqual([{ ok: true }, { ok: true }])
  const calls = vi.mocked(fetch).mock.calls
  expect(calls.filter(([url]) => url === '/api/v1/auth/refresh')).toHaveLength(1)
  expect(bearer(calls.at(-1)!)).toBe('Bearer new')
})

it('a failed refresh gives up: the 401 surfaces and the token is cleared', async () => {
  setAccessToken('old')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'INVALID_REFRESH_TOKEN' } }, { status: 401 })))

  await expect(get('/me')).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' })
  await expect(get('/me')).rejects.toMatchObject({ status: 401 })
  expect(bearer(vi.mocked(fetch).mock.calls.at(-1)!)).toBeNull()
})
