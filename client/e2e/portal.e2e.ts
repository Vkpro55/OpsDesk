import { expect, test, type Page } from '@playwright/test'
import { apiAs, at, newTicket, signIn, unique } from './helpers.ts'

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

test.describe('new ticket', () => {
  test('files a ticket with a file and lands on it', async ({ page }) => {
    await signIn(page, 'customer6@acme.test', '/portal')
    await page.getByRole('main').getByRole('link', { name: 'New ticket' }).click()
    const subject = unique('Printer on fire')
    await page.getByLabel('Subject').fill(subject)
    await page.getByLabel('Category').selectOption('technical')
    await page.getByText('Urgent', { exact: true }).click()
    await page.getByLabel('Description').fill('Smoke everywhere.')
    await page.locator('input[type=file]').setInputFiles({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('smoke') })
    await page.getByRole('button', { name: 'Submit ticket' }).click()

    await expect(page).toHaveURL(/\/portal\/tickets\/[0-9a-f]{24}$/)
    await expect(page.getByRole('heading', { name: subject })).toBeVisible()
    await expect(page.getByText('Smoke everywhere.')).toBeVisible()
    await expect(page.getByText('photo.txt')).toBeVisible()
  })

  test('a refused ticket keeps what was typed', async ({ page }) => {
    await signIn(page, 'customer6@acme.test', '/portal/new')
    await page.getByLabel('Subject').fill('   ')
    await page.getByLabel('Description').fill('Kept after the error.')
    await page.getByText('Low', { exact: true }).click()
    await page.getByRole('button', { name: 'Submit ticket' }).click()
    await expect(page.getByLabel('Subject')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel('Description')).toHaveValue('Kept after the error.')
    await expect(page.getByRole('radio', { name: 'Low' })).toBeChecked()
    await expect(page).toHaveURL(/\/portal\/new$/)
  })

  test('a wrong file type is refused before sending; Cancel goes back', async ({ page }) => {
    await signIn(page, 'customer6@acme.test', '/portal/new')
    await page.locator('input[type=file]').setInputFiles({ name: 'tool.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') })
    await expect(page.getByText('tool.exe: attach PNG, JPG, PDF or TXT files only.')).toBeVisible()
    await page.getByRole('link', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(/\/portal$/)
  })

  test('staff are sent to the queue', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/portal/new')
    await expect(page).toHaveURL(at('/tickets'))
  })
})

test.describe('customer ticket', () => {
  test("another customer's ticket and a malformed id both say not found", async ({ page }) => {
    const theirs = await newTicket(page, 'customer7@acme.test')
    await signIn(page, 'customer8@acme.test', `/portal/tickets/${theirs.id}`)
    await expect(page.getByText("We couldn't find that ticket.", { exact: false })).toBeVisible()
    await page.goto('/portal/tickets/not-an-id')
    await expect(page.getByText("We couldn't find that ticket.", { exact: false })).toBeVisible()
    await page.getByRole('link', { name: /my tickets/i }).last().click()
    await expect(page).toHaveURL(/\/portal$/)
  })

  test('a staff reply arrives live; internal notes never do', async ({ page }) => {
    const t = await newTicket(page, 'customer9@acme.test')
    await signIn(page, 'customer9@acme.test', `/portal/tickets/${t.id}`)
    await expect(page.getByRole('heading', { name: t.subject })).toBeVisible()
    const agent = await apiAs(page, 'agent1@acme.test')
    const post = (body: string, visibility: string) =>
      page.request.post(`/api/v1/tickets/${t.id}/messages`, { headers: agent, data: { body, visibility } })
    expect((await post('Secret: refund approved by finance.', 'internal')).status()).toBe(201)
    expect((await post('We are on it.', 'public')).status()).toBe(201)
    await expect(page.getByText('We are on it.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('We are on it.')).toBeVisible()
    await expect(page.getByText('Secret: refund approved', { exact: false })).toHaveCount(0)
  })

  test('a resolved ticket can be reopened; a closed one offers a new ticket', async ({ page }) => {
    const t = await newTicket(page, 'customer10@acme.test')
    const agent = await apiAs(page, 'agent1@acme.test')
    const move = (to: string) => page.request.post(`/api/v1/tickets/${t.id}/status`, { headers: agent, data: { to } })
    await signIn(page, 'customer10@acme.test', `/portal/tickets/${t.id}`)
    expect((await move('resolved')).status()).toBe(200)
    await expect(page.getByText('We marked this as resolved.', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Reopen' }).click()
    await expect(page.getByText('We marked this as resolved.', { exact: false })).toHaveCount(0)

    expect((await move('resolved')).status()).toBe(200)
    expect((await move('closed')).status()).toBe(200)
    await expect(page.getByText('This ticket is closed.', { exact: false })).toBeVisible()
    await expect(page.getByLabel('Reply')).toHaveCount(0)
    await page.getByRole('link', { name: 'Open a new ticket' }).click()
    await expect(page).toHaveURL(/\/portal\/new$/)
  })

  test('a failed reply keeps the text and says so', async ({ page }) => {
    const t = await newTicket(page, 'customer11@acme.test')
    await page.route('**/api/v1/tickets/*/messages', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 500, body: '{}' }) : route.continue(),
    )
    await signIn(page, 'customer11@acme.test', `/portal/tickets/${t.id}`)
    await page.getByLabel('Reply').fill('Any news?')
    await page.getByRole('button', { name: /Send/ }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByLabel('Reply')).toHaveValue('Any news?')
  })
})
