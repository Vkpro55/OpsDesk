import { expect, test, type Page } from '@playwright/test'
import { at, signIn } from './helpers.ts'

const rows = (page: Page) => page.getByRole('main').getByRole('listitem')
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) })

test.describe('my tickets', () => {
  test('the tab survives opening a ticket and going Back', async ({ page }) => {
    await signIn(page, 'customer2@acme.test', '/portal')
    await tab(page, 'All').click()
    await expect(tab(page, 'All')).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(/tab=all/)
    await rows(page).first().getByRole('link').click()
    await expect(page).toHaveURL(/\/portal\/tickets\//)
    await page.goBack()
    await expect(tab(page, 'All')).toHaveAttribute('aria-selected', 'true')
    await page.reload()
    await expect(tab(page, 'All')).toHaveAttribute('aria-selected', 'true')
  })

  test('Show more appends, and a failed one keeps what is shown', async ({ page }) => {
    const ticket = (n: number) => ({ id: `t${n}`, number: 2000 + n, subject: `Mock ticket ${n}`, status: 'open', lastActivityAt: new Date().toISOString() })
    let cursorCalls = 0
    await page.route('**/api/v1/tickets?*', (route) => {
      if (!route.request().url().includes('cursor=')) return route.fulfill({ json: { items: [ticket(1), ticket(2)], nextCursor: 'c1' } })
      cursorCalls++
      return cursorCalls === 1
        ? route.fulfill({ json: { items: [ticket(3)], nextCursor: 'c2' } })
        : route.fulfill({ status: 500, body: '{}' })
    })
    await signIn(page, 'customer3@acme.test', '/portal')
    await expect(rows(page)).toHaveCount(2)
    await page.getByRole('button', { name: 'Show more' }).click()
    await expect(rows(page)).toHaveCount(3)
    await page.getByRole('button', { name: 'Show more' }).click()
    await expect(page.getByText("We couldn't load more tickets. Try again.")).toBeVisible()
    await expect(rows(page)).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'Show more' })).toBeEnabled()
  })

  test('each tab has its own empty state', async ({ page }) => {
    await page.route('**/api/v1/tickets/counts', (route) =>
      route.fulfill({ json: { open: 0, in_progress: 0, waiting_on_customer: 0, resolved: 0, closed: 0, unassigned: 0, mine: 0 } }),
    )
    await page.route('**/api/v1/tickets?*', (route) => route.fulfill({ json: { items: [], nextCursor: null } }))
    await signIn(page, 'customer4@acme.test', '/portal')
    await expect(page.getByText('You have no open tickets.', { exact: false })).toBeVisible()
    await tab(page, 'Resolved').click()
    await expect(page.getByText('No resolved tickets yet.')).toBeVisible()
    await tab(page, 'All').click()
    await expect(page.getByText("You haven't opened any tickets yet.")).toBeVisible()
  })

  test('a failed load says so; staff are sent to the queue', async ({ page }) => {
    await page.route('**/api/v1/tickets?*', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'customer5@acme.test', '/portal')
    await expect(page.getByText("We couldn't load your tickets. Refresh the page to try again.")).toBeVisible()

    await page.unroute('**/api/v1/tickets?*')
    await signIn(page, 'agent1@acme.test', '/portal')
    await expect(page).toHaveURL(at('/tickets'))
  })
})
