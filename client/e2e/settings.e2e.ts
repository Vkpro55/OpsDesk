import { expect, test, type Page } from '@playwright/test'
import { at, newTicket, PASSWORD, signIn, unique } from './helpers.ts'

async function newOrg(page: Page) {
  const res = await page.request.post('/api/v1/auth/signup', {
    data: { orgName: unique('Settings Co'), name: 'Sam Owner', email: `${unique('sam')}@example.com`, password: PASSWORD },
  })
  expect(res.status()).toBe(201)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Ticket categories' })).toBeVisible()
}

const save = (page: Page) => page.getByRole('button', { name: 'Save changes' }).click()

test.describe('settings', () => {
  test('the owner saves every section and it survives a reload', async ({ page }) => {
    await newOrg(page)
    const name = unique('Renamed Co')
    await page.getByLabel('Name', { exact: true }).fill(name)
    await page.getByLabel('Timezone').selectOption('Europe/London')
    await page.getByLabel('Saturday').check()
    await page.getByLabel('Saturday opens').fill('10:00')
    await page.getByLabel('Saturday closes').fill('14:00')
    await page.getByLabel('P1 · Urgent first response').fill('30m')
    await page.getByLabel('New category').fill('Shipping')
    await page.getByLabel('New category').press('Enter')
    await page.getByLabel(/Least-loaded/).check()
    await save(page)
    await expect(page.getByRole('status')).toHaveText('Saved.')
    await expect(page.getByRole('navigation').getByText(name)).toBeVisible()

    await page.reload()
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name)
    await expect(page.getByLabel('Timezone')).toHaveValue('Europe/London')
    await expect(page.getByLabel('Saturday closes')).toHaveValue('14:00')
    await expect(page.getByLabel('P1 · Urgent first response')).toHaveValue('30m')
    await expect(page.getByText('Shipping')).toBeVisible()
    await expect(page.getByLabel(/Least-loaded/)).toBeChecked()
  })

  test('bad input is caught before saving, and Discard brings back the saved values', async ({ page }) => {
    await newOrg(page)
    let patches = 0
    page.on('request', (r) => r.method() === 'PATCH' && patches++)
    await page.getByLabel('Monday closes').fill('08:00')
    await page.getByLabel('P2 · High first response').fill('soon')
    await page.getByLabel('P3 · Normal resolution').fill('1m')
    await save(page)
    await expect(page.getByText('Closing time must be after opening time.')).toBeVisible()
    await expect(page.getByText('Use d, h or m, like 4h or 1d 2h.')).toBeVisible()
    await expect(page.getByText('Must be at least the first response.')).toBeVisible()
    await expect(page.getByLabel('P2 · High first response')).toHaveValue('soon')
    expect(patches).toBe(0)

    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByLabel('Monday closes')).toHaveValue('18:00')
    await expect(page.getByText('Closing time must be after opening time.')).toHaveCount(0)
  })

  test('a week with no open day is refused', async ({ page }) => {
    await newOrg(page)
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
      await page.getByLabel(day, { exact: true }).uncheck()
    await save(page)
    await expect(page.getByText('Open at least one day.')).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Monday', { exact: true })).toBeChecked()
  })

  test('removing every category is refused', async ({ page }) => {
    await newOrg(page)
    const removeButtons = page.getByRole('button', { name: /^Remove / })
    while (await removeButtons.count()) await removeButtons.first().click()
    await expect(page.getByText('No categories yet.')).toBeVisible()
    await save(page)
    await expect(page.getByText('Keep at least one category.')).toBeVisible()
  })

  test('a new category is offered on tickets without a reload', async ({ page }) => {
    const { subject } = await newTicket(page, 'customer12@acme.test')
    await signIn(page, 'manager@acme.test', '/settings')
    const category = unique('Returns').toLowerCase()
    await page.getByLabel('New category').fill(category)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await save(page)
    await expect(page.getByRole('status')).toHaveText('Saved.')

    await page.getByRole('link', { name: 'Tickets' }).click()
    await expect(page).toHaveURL(at('/tickets'))
    await page.getByRole('link', { name: subject }).click()
    await expect(page.getByRole('combobox', { name: 'Category' }).locator('option', { hasText: category })).toHaveCount(1)
  })

  test('a manager cannot rename the org or change its timezone', async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/settings')
    await expect(page.getByLabel('Name', { exact: true })).toHaveAttribute('readonly', '')
    await expect(page.getByLabel('Timezone')).toBeDisabled()
    await save(page)
    await expect(page.getByRole('status')).toHaveText('Saved.')
  })

  test('agents are sent back to the queue; a failed load says so', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/settings')
    await expect(page).toHaveURL(at('/tickets'))

    await page.route('**/api/v1/org/settings', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'manager@acme.test', '/settings')
    await expect(page.getByText("We couldn't load settings. Refresh the page to try again.")).toBeVisible()
  })
})
