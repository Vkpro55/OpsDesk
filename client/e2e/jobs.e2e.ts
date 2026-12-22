import { expect, test, type Page } from '@playwright/test'
import { apiAs, at, newTicket, PASSWORD, signIn, unique } from './helpers.ts'

const panel = (page: Page) => page.getByRole('tabpanel')
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(name) })

async function setWebhook(page: Page, webhookUrl: string | null) {
  const headers = await apiAs(page, 'owner@initech.test')
  const res = await page.request.patch('/api/v1/org/settings', { headers, data: { webhookUrl } })
  expect(res.status()).toBe(200)
}

test.describe('jobs', () => {
  test('a failing webhook retries with backoff, lands in dead-letter and can be discarded', async ({ page }) => {
    test.setTimeout(120_000)
    await setWebhook(page, `http://localhost:4000/api/v1/dev/flaky-webhook?key=${unique('jobs')}&fails=20`)
    try {
      await newTicket(page, 'customer1@initech.test')
      await signIn(page, 'manager@initech.test', '/jobs')
      await expect(page.getByText('MongoDB up')).toBeVisible()
      await expect(page.getByText('Workers 1')).toBeVisible()
      await expect(page.getByText(/^Exponential backoff: 2s, 4s, 8s, 16s\./)).toBeVisible()

      const retrying = panel(page).getByRole('row').filter({ hasText: 'webhook-delivery' })
      await expect(retrying).toContainText(/\d of 5/, { timeout: 15_000 })
      await expect(retrying).toContainText('The webhook answered 502.')
      await retrying.getByRole('button', { name: 'Retry now' }).click()
      await expect(page.getByRole('alert')).toHaveCount(0)

      await tab(page, 'Dead-letter').click()
      const dead = panel(page).getByRole('row').filter({ hasText: 'webhook-delivery' })
      await expect(dead).toContainText('5 tried', { timeout: 60_000 })
      page.once('dialog', (d) => d.dismiss())
      await dead.getByRole('button', { name: 'Discard' }).click()
      await expect(dead).toBeVisible()
      page.once('dialog', (d) => d.accept())
      await dead.getByRole('button', { name: 'Discard' }).click()
      await expect(panel(page).getByText('No jobs in dead-letter.')).toBeVisible()
    } finally {
      await setWebhook(page, null)
    }
  })

  test("a new org sees empty lists, not another org's jobs", async ({ page }) => {
    const res = await page.request.post('/api/v1/auth/signup', {
      data: { orgName: unique('Quiet Co'), name: 'Quinn Owner', email: `${unique('quinn')}@example.com`, password: PASSWORD },
    })
    expect(res.status()).toBe(201)
    await page.goto('/jobs')
    await expect(panel(page).getByText('No jobs are waiting to retry.')).toBeVisible()
    await tab(page, 'Dead-letter').click()
    await expect(panel(page).getByText('No jobs in dead-letter.')).toBeVisible()
    await tab(page, 'Completed').click()
    await expect(panel(page).getByText('No completed jobs in the last 24 hours.')).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: 'sla-breach-check' })).toBeVisible()
  })

  test('a refused action shows its error', async ({ page }) => {
    const zero = { waiting: 0, active: 0, retrying: 1, dead: 0, completed: 0 }
    const overview = {
      health: { mongo: true, redis: true, workers: 1 },
      totals: zero,
      queues: [{ name: 'webhook-delivery', ...zero }],
      scheduled: [],
      backoff: { attempts: 5, delaysMs: [2000] },
      retrying: [{ id: 'x1', queue: 'webhook-delivery', name: 'ticket-event', attemptsMade: 1, attempts: 5, error: 'boom', nextTryAt: null }],
      deadLetter: [],
      completed: [],
    }
    await page.route('**/api/v1/admin/jobs', (route) => route.fulfill({ json: overview }))
    await page.route('**/api/v1/admin/jobs/*/x1/retry', (route) =>
      route.fulfill({ status: 404, json: { error: { code: 'JOB_NOT_FOUND', message: 'That job is gone.' } } }),
    )
    await signIn(page, 'manager@acme.test', '/jobs')
    await panel(page).getByRole('button', { name: 'Retry now' }).click()
    await expect(page.getByText('That job is gone.')).toBeVisible()
  })

  test('a failed refresh keeps the data but says it is stale', async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/jobs')
    await expect(page.getByText('MongoDB up')).toBeVisible()
    await page.route('**/api/v1/admin/jobs', (route) => route.fulfill({ status: 503, body: '{}' }))
    await expect(page.getByText("We couldn't refresh the jobs. Showing the last data we loaded.")).toBeVisible()
    await expect(page.getByText('MongoDB up')).toBeVisible()
    await page.unroute('**/api/v1/admin/jobs')
    await expect(page.getByText("We couldn't refresh the jobs.", { exact: false })).toHaveCount(0)
  })

  test('agents are sent back to the queue; a failed load says so', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/jobs')
    await expect(page).toHaveURL(at('/tickets'))

    await page.route('**/api/v1/admin/jobs', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'manager@acme.test', '/jobs')
    await expect(page.getByText("We couldn't load the jobs. Refresh the page to try again.")).toBeVisible()
  })
})
