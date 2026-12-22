import { expect, test, type Page } from '@playwright/test'
import { apiAs, at, PASSWORD, signIn, unique } from './helpers.ts'

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text })
const inviteRoles = (page: Page) => page.getByRole('combobox', { name: 'Role', exact: true }).locator('option')

async function openTickets(page: Page, manager: string, userId: string) {
  const headers = await apiAs(page, manager)
  const res = await page.request.get(`/api/v1/tickets?assignee=${userId}&status=open,in_progress,waiting_on_customer`, {
    headers,
  })
  return ((await res.json()).items as unknown[]).length
}

async function memberOf(page: Page, manager: string, email: string) {
  const headers = await apiAs(page, manager)
  const { members } = await (await page.request.get('/api/v1/members', { headers })).json()
  return members.find((m: { email: string }) => m.email === email) as { id: string; userId: string; openTicketCount: number }
}

test.describe('members', () => {
  test('a manager sees both tabs and manages only roles below theirs', async ({ page }) => {
    await signIn(page, 'manager@acme.test', '/members')
    await expect(page.getByRole('tab', { name: /Team/ })).toHaveAttribute('aria-selected', 'true')
    const owner = row(page, 'owner@acme.test')
    await expect(owner.getByRole('combobox')).toBeDisabled()
    await expect(owner.getByRole('button', { name: 'Remove' })).toHaveCount(0)
    await expect(row(page, 'manager@acme.test').getByRole('button', { name: 'Remove' })).toHaveCount(0)
    await expect(row(page, 'agent1@acme.test').getByRole('button', { name: 'Remove' })).toBeVisible()
    await expect(inviteRoles(page)).toHaveText(['Agent', 'Customer'])

    await page.getByRole('tab', { name: /Customers/ }).click()
    await expect(row(page, 'customer1@acme.test')).toBeVisible()
    await expect(row(page, 'agent1@acme.test')).toHaveCount(0)
  })

  test('the owner invites a manager; repeats and existing members are refused', async ({ page }) => {
    const email = `${unique('new-manager')}@example.com`
    await signIn(page, 'owner@initech.test', '/members')
    await expect(inviteRoles(page)).toHaveText(['Manager', 'Agent', 'Customer'])

    await page.getByLabel('Email').fill(email)
    await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('manager')
    await page.getByRole('button', { name: 'Send invite' }).click()
    await expect(page.getByRole('status')).toHaveText(`Invite sent to ${email}.`)
    await expect(page.getByLabel('Email')).toHaveValue('')
    await expect(row(page, email)).toContainText('Invited')
    await row(page, email).getByRole('button', { name: 'Resend' }).click()
    await expect(row(page, email).getByRole('button', { name: 'Resend' })).toBeEnabled()

    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Send invite' }).click()
    await expect(page.getByText('This email already has a pending invite.')).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue(email)

    await page.getByLabel('Email').fill('agent1@initech.test')
    await page.getByRole('button', { name: 'Send invite' }).click()
    await expect(page.getByText('This person is already a member of this organization.')).toBeVisible()
  })

  test('making an agent a customer moves them to Customers and frees their open tickets', async ({ page }) => {
    const before = await memberOf(page, 'manager@globex.test', 'agent3@globex.test')
    expect(await openTickets(page, 'manager@globex.test', before.userId)).toBeGreaterThan(0)
    await signIn(page, 'manager@globex.test', '/members')

    await row(page, 'agent3@globex.test').getByRole('combobox').selectOption('customer')
    await expect(row(page, 'agent3@globex.test')).toHaveCount(0)
    await page.getByRole('tab', { name: /Customers/ }).click()
    await expect(row(page, 'agent3@globex.test')).toBeVisible()
    expect(await openTickets(page, 'manager@globex.test', before.userId)).toBe(0)
    expect((await memberOf(page, 'manager@globex.test', 'agent3@globex.test')).openTicketCount).toBe(0)
  })

  test('remove asks first, then signs the person out and frees their tickets', async ({ page }) => {
    const before = await memberOf(page, 'manager@globex.test', 'agent2@globex.test')
    await signIn(page, 'manager@globex.test', '/members')

    page.once('dialog', (d) => d.dismiss())
    await row(page, 'agent2@globex.test').getByRole('button', { name: 'Remove' }).click()
    await expect(row(page, 'agent2@globex.test')).toBeVisible()

    page.once('dialog', (d) => d.accept())
    await row(page, 'agent2@globex.test').getByRole('button', { name: 'Remove' }).click()
    await expect(row(page, 'agent2@globex.test')).toHaveCount(0)
    await expect(page.getByText('Their open tickets go back to Unassigned')).toBeVisible()
    expect(await openTickets(page, 'manager@globex.test', before.userId)).toBe(0)
    const login = await page.request.post('/api/v1/auth/login', {
      data: { email: 'agent2@globex.test', password: PASSWORD },
    })
    expect(login.status()).not.toBe(200)
  })

  test('agents are sent back to the queue', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/members')
    await expect(page).toHaveURL(at('/tickets'))
    await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0)
  })

  test('a failed load says so', async ({ page }) => {
    await page.route('**/api/v1/members', (route) => route.fulfill({ status: 500, body: '{}' }))
    await signIn(page, 'manager@acme.test', '/members')
    await expect(page.getByText("We couldn't load members. Refresh the page to try again.")).toBeVisible()
  })

  test('a new organization has no customers yet', async ({ page }) => {
    const res = await page.request.post('/api/v1/auth/signup', {
      data: { orgName: unique('Empty Co'), name: 'Erin Owner', email: `${unique('erin')}@example.com`, password: PASSWORD },
    })
    expect(res.status()).toBe(201)
    await page.goto('/members')
    await page.getByRole('tab', { name: /Customers/ }).click()
    await expect(page.getByText('No one here yet. Send an invite above.')).toBeVisible()
  })
})
