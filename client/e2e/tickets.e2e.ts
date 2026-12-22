import { expect, test, type Page } from '@playwright/test'
import { apiAs, at, signIn, unique } from './helpers.ts'

const rows = (page: Page) => page.locator('tbody tr')
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) })

test.describe('ticket queue', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/tickets')
  })

  test('opens All open with counts, 25 rows and paging', async ({ page }) => {
    await expect(page).toHaveURL(at('/tickets'))
    await expect(tab(page, 'All open')).toHaveAttribute('aria-selected', 'true')
    await expect(rows(page)).toHaveCount(25)
    await expect(page.getByText('Page 1 · sorted by last update')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.getByText(/^Page 2/)).toBeVisible()
    await page.getByRole('button', { name: 'Previous' }).click()
    await expect(page.getByText(/^Page 1/)).toBeVisible()
    await page.goBack()
    await expect(page.getByText(/^Page 2/)).toBeVisible()
    await tab(page, 'Unassigned').click()
    await expect(page.getByText(/^Page 1/)).toBeVisible()
  })

  test('tabs change the URL, Back returns to the previous tab, reload keeps it', async ({ page }) => {
    await tab(page, 'Unassigned').click()
    await expect(page).toHaveURL(/assignee=none/)
    await expect(rows(page).first()).toContainText('Unassigned')
    await tab(page, 'At risk').click()
    await expect(page).toHaveURL(/slaState=at_risk/)
    await page.goBack()
    await expect(tab(page, 'Unassigned')).toHaveAttribute('aria-selected', 'true')
    await page.reload()
    await expect(tab(page, 'Unassigned')).toHaveAttribute('aria-selected', 'true')
  })

  test('a priority filter narrows the rows and its chip clears it', async ({ page }) => {
    await page.getByRole('button', { name: /^Priority/ }).click()
    const dialog = page.getByRole('dialog', { name: /priority/i })
    await dialog.getByLabel(/Urgent/).check()
    await dialog.getByRole('button', { name: 'Apply' }).click()
    await expect(page).toHaveURL(/priority=urgent/)
    for (const row of await rows(page).all()) await expect(row).toContainText('Urgent')
    await page.getByRole('button', { name: /Clear all/i }).click()
    await expect(page).not.toHaveURL(/priority=/)
  })

  test('nothing matches: an empty message, not a blank table', async ({ page }) => {
    await page.goto('/tickets?q=zzqqxxnothing')
    await expect(page.getByText('No tickets match these filters.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  test('header search sets ?q and ranks best match first', async ({ page }) => {
    const subject = await rows(page).first().getByRole('link').innerText()
    const word = subject.split(' ').find((w) => w.length > 5)!
    await page.getByLabel('Search tickets').fill(word)
    await expect(page).toHaveURL(new RegExp(`q=${word}`))
    await expect(page.getByText(/best match first/)).toBeVisible()
    await expect(rows(page).first()).toContainText(new RegExp(word, 'i'))
    await page.getByLabel('Search tickets').fill('')
    await expect(page).not.toHaveURL(/q=/)
  })

  test('Back from a ticket returns to the same page of the queue', async ({ page }) => {
    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.getByText(/^Page 2/)).toBeVisible()
    const first = await rows(page).first().getByRole('link').innerText()
    await rows(page).first().getByRole('link').click()
    await expect(page).toHaveURL(/\/tickets\/[a-f0-9]{24}$/)
    await page.goBack()
    await expect(page.getByText(/^Page 2/)).toBeVisible()
    await expect(rows(page).first()).toContainText(first)
  })

  test('save a view, a duplicate name is refused, delete it', async ({ page }) => {
    const name = unique('Urgent')
    await page.goto('/tickets?status=open&priority=urgent')
    await page.getByRole('button', { name: '+ Save view' }).click()
    await page.getByLabel('View name').fill(name)
    await page.getByRole('button', { name: 'Save view', exact: true }).click()
    await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true')

    await page.getByRole('button', { name: '+ Save view' }).click()
    await page.getByLabel('View name').fill(name)
    await page.getByRole('button', { name: 'Save view', exact: true }).click()
    await expect(page.getByLabel('View name')).toHaveAttribute('aria-invalid', 'true')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Delete view' }).click()
    await expect(tab(page, name)).toHaveCount(0)
  })

  test('loading, then a load failure shows an error', async ({ page }) => {
    await page.route('**/api/v1/tickets?*', async (r) => {
      await new Promise((done) => setTimeout(done, 400))
      await r.fulfill({ status: 500, body: '{}' })
    })
    await page.reload()
    await expect(page.getByText('Loading tickets…')).toBeVisible()
    await expect(page.getByText("We couldn't load tickets. Refresh the page to try again.")).toBeVisible()
  })

  test('export starts, and a failure says so', async ({ page }) => {
    await page.getByRole('button', { name: 'Export CSV' }).click()
    await expect(page.getByText(/Exporting tickets/)).toBeVisible()
    await page.route('**/api/v1/reports/tickets', (r) => r.fulfill({ status: 500, body: '{}' }))
    await page.reload()
    await page.getByRole('button', { name: 'Export CSV' }).click()
    await expect(page.getByText("Couldn't start the export. Please try again.")).toBeVisible()
  })

  test('a new customer ticket appears live, marked New', async ({ page }) => {
    await expect(rows(page)).toHaveCount(25)
    const subject = unique('Live ticket')
    const headers = await apiAs(page, 'customer3@acme.test')
    const res = await page.request.post('/api/v1/tickets', {
      headers,
      data: { subject, description: 'Created during the e2e run.', category: 'billing' },
    })
    expect(res.status()).toBe(201)
    const row = rows(page).filter({ hasText: subject })
    await expect(row).toBeVisible()
    await expect(row.getByText('New', { exact: true })).toBeVisible()
  })
})

test.describe('queue access', () => {
  test('customers are sent to the portal; agents cannot open admin pages', async ({ page }) => {
    await signIn(page, 'customer1@acme.test', '/tickets')
    await expect(page).toHaveURL('/portal')
    await page.context().clearCookies()
    await signIn(page, 'agent1@acme.test', '/members')
    await expect(page).toHaveURL(at('/tickets'))
    await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0)
  })

  test('an agent sees their own open tickets under My open', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/tickets')
    await tab(page, 'My open').click()
    await expect(page).toHaveURL(/assignee=me/)
    const name = (await page.getByRole('navigation', { name: 'Main' }).locator('.truncate.font-medium').innerText()).trim()
    for (const row of (await rows(page).all()).slice(0, 5)) await expect(row).toContainText(name)
  })
})
