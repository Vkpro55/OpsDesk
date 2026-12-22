import { expect, request, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

export const PASSWORD = 'Password123!'

export async function signIn(page: Page, email: string, path = '/') {
  const res = await page.request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(res.status()).toBe(200)
  await page.goto(path)
}

// Own request context: page.request shares the browser's cookies, so it would switch its session.
export async function apiAs(_page: Page, email: string) {
  const api = await request.newContext({ baseURL: 'http://localhost:5173' })
  const res = await api.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(res.status()).toBe(200)
  const { accessToken } = await res.json()
  await api.dispose()
  return { Authorization: `Bearer ${accessToken}` }
}

// The worker "sends" email by logging it (no provider in tests).
export async function inviteLink(email: string) {
  let link: string | undefined
  await expect
    .poll(() => {
      const lines = readFileSync('../server/logs/app.log', 'utf8').trim().split('\n').reverse()
      const sent = lines.map((l) => JSON.parse(l)).find((l) => l.template === 'invite' && l.to === email)
      link = sent?.text.match(/https?:\/\/\S+\/invite\/\S+/)?.[0]
      return link
    })
    .toBeTruthy()
  return new URL(link!).pathname
}

export const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}`

export const at = (path: string) => new RegExp(`${path}(\\?.*)?$`)

export async function newTicket(page: Page, customer: string, subject = unique('Ticket')) {
  const headers = await apiAs(page, customer)
  const res = await page.request.post('/api/v1/tickets', {
    headers,
    data: { subject, description: `About ${subject}.`, category: 'billing' },
  })
  expect(res.status()).toBe(201)
  const { id } = await res.json()
  return { id: id as string, subject, headers }
}
