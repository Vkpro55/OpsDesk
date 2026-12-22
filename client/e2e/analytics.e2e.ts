import { expect, test } from '@playwright/test'
import { at, PASSWORD, signIn, unique } from './helpers.ts'

test.describe('analytics', () => {
  test('the range lives in the URL: reload and Back keep it', async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/analytics')
    await expect(page.getByText('Tickets created', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Range')).toHaveValue('30d')

    await page.getByLabel('Range').selectOption('7d')
    await expect(page).toHaveURL(/range=7d/)
    await expect(page.getByText('Last 7 days').last()).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Range')).toHaveValue('7d')
    await page.goBack()
    await expect(page.getByLabel('Range')).toHaveValue('30d')
  })

  test('a slow answer for an earlier range never replaces the newer one', async ({ page }) => {
    await page.route('**/api/v1/analytics?range=90d', async (route) => {
      const res = await route.fetch()
      const data = await res.json()
      await new Promise((r) => setTimeout(r, 1500))
      await route.fulfill({ response: res, json: { ...data, totals: { ...data.totals, created: 987654 } } }).catch(() => {})
    })
    await signIn(page, 'manager@acme.test', '/analytics')
    await expect(page.getByText('Tickets created', { exact: true })).toBeVisible()
    await page.getByLabel('Range').selectOption('90d')
    await page.getByLabel('Range').selectOption('7d')
    await page.waitForTimeout(2500)
    await expect(page.getByText('987,654')).toHaveCount(0)
    await expect(page.getByText('Last 7 days').last()).toBeVisible()
  })

  test('a new organization sees empty charts, not errors', async ({ page }) => {
    const res = await page.request.post('/api/v1/auth/signup', {
      data: { orgName: unique('Fresh Co'), name: 'Fay Owner', email: `${unique('fay')}@example.com`, password: PASSWORD },
    })
    expect(res.status()).toBe(201)
    await page.goto('/analytics')
    await expect(page.getByText('No tickets in this range.').first()).toBeVisible()
    await expect(page.getByText("We couldn't load analytics.", { exact: false })).toHaveCount(0)
  })

  test('agents are sent back to the queue; a failed load says so', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/analytics')
    await expect(page).toHaveURL(at('/tickets'))

    await page.route('**/api/v1/analytics?*', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'manager@acme.test', '/analytics')
    await expect(page.getByText("We couldn't load analytics. Refresh the page to try again.")).toBeVisible()
  })
})
