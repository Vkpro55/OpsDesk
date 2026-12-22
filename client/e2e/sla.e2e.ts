import { expect, test, type Page } from '@playwright/test'
import { apiAs, at, PASSWORD, signIn, unique } from './helpers.ts'

const breachedNow = (page: Page) =>
  page.locator('div').filter({ has: page.getByText('Breached now', { exact: true }) }).last()

test.describe('sla', () => {
  test('a breached ticket opens from the list and Back keeps the range', async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/sla?range=7d')
    await expect(page.getByLabel('Range')).toHaveValue('7d')
    const first = page.getByRole('link', { name: /^#\d+/ }).first()
    await expect(first).toBeVisible()
    const number = (await first.textContent())!.match(/#(\d+)/)![1]
    await first.click()
    await expect(page).toHaveURL(/\/tickets\/[0-9a-f]{24}$/)
    await expect(page.getByText(`#${number}`).first()).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/sla\?range=7d$/)
    await expect(page.getByLabel('Range')).toHaveValue('7d')
  })

  test('resolving a breached ticket updates the counts live', async ({ page }) => {
    await signIn(page, 'manager@globex.test', '/sla')
    const count = breachedNow(page).getByText(/^\d+$/)
    await expect(count).toBeVisible()
    const before = Number(await count.textContent())
    expect(before).toBeGreaterThan(0)

    const headers = await apiAs(page, 'manager@globex.test')
    const { breached } = await (await page.request.get('/api/v1/sla/summary?range=30d', { headers })).json()
    const res = await page.request.post(`/api/v1/tickets/${breached[0].id}/status`, { headers, data: { to: 'resolved' } })
    expect(res.status()).toBe(200)
    await expect(count).toHaveText(String(before - 1))
  })

  test('a new organization has nothing at risk or breached', async ({ page }) => {
    const res = await page.request.post('/api/v1/auth/signup', {
      data: { orgName: unique('Calm Co'), name: 'Cal Owner', email: `${unique('cal')}@example.com`, password: PASSWORD },
    })
    expect(res.status()).toBe(201)
    await page.goto('/sla')
    await expect(page.getByText('Nothing at risk right now.')).toBeVisible()
    await expect(page.getByText('No open ticket is past its target.')).toBeVisible()
  })

  test('agents are sent back to the queue; a failed load says so', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/sla')
    await expect(page).toHaveURL(at('/tickets'))

    await page.route('**/api/v1/sla/summary?*', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'manager@acme.test', '/sla')
    await expect(page.getByText("We couldn't load the SLA numbers. Refresh the page to try again.")).toBeVisible()
  })
})
