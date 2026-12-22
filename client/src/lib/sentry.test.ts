import type { ErrorEvent } from '@sentry/react'
import { expect, it } from 'vitest'
import { ApiError } from './api'
import { scrubEvent } from './sentry'

it('keeps only the URL, hides invite tokens and tags API errors with their requestId', () => {
  const event = scrubEvent(
    {
      type: undefined,
      request: { url: 'https://opsdesk.example/invite/abc123', headers: { Cookie: 'rt=secret' } },
      breadcrumbs: [{ category: 'navigation', data: { from: '/invite/abc123', to: '/tickets' } }],
    } as ErrorEvent,
    { originalException: new ApiError(500, 'INTERNAL_ERROR', 'boom', {}, 'req-9') },
  )
  expect(event.request).toEqual({ url: 'https://opsdesk.example/invite/[token]' })
  expect(event.breadcrumbs![0].data).toEqual({ from: '/invite/[token]', to: '/tickets' })
  expect(event.tags).toEqual({ requestId: 'req-9' })
})
