import { expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

export const PASSWORD = 'Password123!'

export async function signIn(page: Page, email: string, path = '/') {
  const res = await page.request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(res.status()).toBe(200)
  await page.goto(path)
}

export async function apiAs(page: Page, email: string) {
  const res = await page.request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  const { accessToken } = await res.json()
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
