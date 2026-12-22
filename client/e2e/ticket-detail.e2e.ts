import { expect, test, type Page } from '@playwright/test'
import { apiAs, newTicket, signIn, unique } from './helpers.ts'

const thread = (page: Page) => page.locator('ol')
const sidebar = (page: Page) => page.locator('aside')

async function customerMessages(page: Page, id: string, headers: Record<string, string>) {
  const res = await page.request.get(`/api/v1/tickets/${id}/messages`, { headers })
  expect(res.status()).toBe(200)
  return ((await res.json()).items as { body?: string }[]).map((m) => m.body ?? '')
}

test.describe('ticket detail', () => {
  test('missing, malformed, other-org and failing tickets', async ({ page }) => {
    const globex = await newTicket(page, 'customer1@globex.test')
    await signIn(page, 'manager@acme.test', '/tickets/000000000000000000000000')
    await expect(page.getByText("That ticket doesn't exist.")).toBeVisible()
    await page.getByRole('link', { name: 'Back to tickets' }).click()
    await expect(page).toHaveURL(/\/tickets\?/)

    await page.goto(`/tickets/${globex.id}`)
    await expect(page.getByText("That ticket doesn't exist.")).toBeVisible()
    await expect(page.getByText(globex.subject)).toHaveCount(0)

    await page.goto('/tickets/not-an-id')
    await expect(page.getByText("That ticket doesn't exist.")).toBeVisible()

    await page.route('**/api/v1/tickets/*/messages', (r) => r.fulfill({ status: 500, body: '{}' }))
    await page.goto(`/tickets/${globex.id.replace(/.$/, '0')}`)
    await expect(page.getByText(/couldn't load this ticket|doesn't exist/)).toBeVisible()
  })

  test('reply reaches the customer; an internal note never does', async ({ page }) => {
    const t = await newTicket(page, 'customer4@acme.test')
    await signIn(page, 'agent1@acme.test', `/tickets/${t.id}`)
    await expect(page.getByRole('heading', { name: t.subject })).toBeVisible()

    let sent = false
    page.on('request', (r) => {
      if (r.url().endsWith('/messages') && r.method() === 'POST') sent = true
    })
    await page.getByRole('button', { name: 'Send reply' }).click()
    expect(sent).toBe(false)

    const reply = unique('Public reply')
    await page.getByRole('textbox', { name: /Reply to/ }).fill(reply)
    await page.getByRole('button', { name: 'Send reply' }).click()
    await expect(thread(page).getByText(reply)).toBeVisible()
    await expect(page.getByRole('textbox', { name: /Reply to/ })).toHaveValue('')

    await page.getByRole('tab', { name: 'Internal note' }).click()
    const note = unique('Secret note')
    await page.getByRole('textbox', { name: 'Internal note' }).fill(note)
    await page.getByRole('button', { name: 'Add internal note' }).click()
    const noteItem = thread(page).locator('li').filter({ hasText: note })
    await expect(noteItem.getByText('Internal note · hidden from customer')).toBeVisible()

    const seen = await customerMessages(page, t.id, t.headers)
    expect(seen.some((b) => b.includes(reply))).toBe(true)
    expect(seen.some((b) => b.includes(note))).toBe(false)
  })

  test('status moves follow the state machine; closed takes no replies', async ({ page }) => {
    const t = await newTicket(page, 'customer5@acme.test')
    await signIn(page, 'manager@acme.test', `/tickets/${t.id}`)
    await page.getByRole('button', { name: 'In progress', exact: true }).click()
    await expect(page.locator('header').getByText('In progress').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Closed', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Resolved', exact: true }).click()
    await page.getByRole('button', { name: 'Closed', exact: true }).click()
    await expect(page.getByText('This ticket is closed. It takes no more replies or notes.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send reply' })).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('This ticket is closed.', { exact: false })).toBeVisible()
  })

  test('a rejected action shows its error and the page stays usable', async ({ page }) => {
    const t = await newTicket(page, 'customer5@acme.test')
    await signIn(page, 'manager@acme.test', `/tickets/${t.id}`)
    await page.route('**/api/v1/tickets/*/status', (r) =>
      r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INVALID_TRANSITION', message: 'Someone else moved it first.' } }) }),
    )
    await page.getByRole('button', { name: 'In progress', exact: true }).click()
    await expect(page.getByText('Someone else moved it first.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'In progress', exact: true })).toBeEnabled()
  })

  test('assignment: agents take or drop, managers pick anyone', async ({ page }) => {
    const t = await newTicket(page, 'customer6@acme.test')
    await signIn(page, 'agent2@acme.test', `/tickets/${t.id}`)
    await expect(sidebar(page).getByRole('combobox', { name: 'Assignee' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Assign to me' }).click()
    await expect(page.getByRole('button', { name: 'Unassign' })).toBeVisible()

    await page.context().clearCookies()
    await signIn(page, 'manager@acme.test', `/tickets/${t.id}`)
    const select = sidebar(page).getByRole('combobox', { name: 'Assignee' })
    await select.selectOption({ label: 'Unassigned' })
    await expect(select).toHaveValue('')
    await page.reload()
    await expect(sidebar(page).getByRole('combobox', { name: 'Assignee' })).toHaveValue('')
  })

  test('priority, category and tags save and survive a reload', async ({ page }) => {
    const t = await newTicket(page, 'customer7@acme.test')
    await signIn(page, 'agent1@acme.test', `/tickets/${t.id}`)
    await sidebar(page).getByRole('combobox', { name: 'Priority' }).selectOption('urgent')
    await sidebar(page).getByRole('combobox', { name: 'Category' }).selectOption('technical')
    await sidebar(page).getByLabel('New tag').fill(' VIP ')
    await sidebar(page).getByRole('button', { name: '+ Add' }).click()
    await expect(sidebar(page).getByText('vip')).toBeVisible()
    await sidebar(page).getByLabel('New tag').fill('vip')
    await sidebar(page).getByRole('button', { name: '+ Add' }).click()
    await expect(sidebar(page).getByText('vip')).toHaveCount(1)

    await page.reload()
    await expect(sidebar(page).getByRole('combobox', { name: 'Priority' })).toHaveValue('urgent')
    await expect(sidebar(page).getByRole('combobox', { name: 'Category' })).toHaveValue('technical')
    await sidebar(page).getByRole('button', { name: /Remove vip/i }).click()
    await expect(sidebar(page).getByText('None').first()).toBeVisible()
  })

  test('merge moves the thread and closes the source; link shows both ways', async ({ page }) => {
    const a = await newTicket(page, 'customer8@acme.test', unique('Merge source'))
    const b = await newTicket(page, 'customer8@acme.test', unique('Merge target'))
    const c = await newTicket(page, 'customer9@acme.test', unique('Link other'))
    await signIn(page, 'manager@acme.test', `/tickets/${a.id}`)

    await page.getByRole('button', { name: 'Link', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Find a ticket').fill(c.subject)
    await dialog.getByText(c.subject).click()
    await dialog.getByRole('button', { name: 'Link tickets' }).click()
    await expect(dialog).toBeHidden()
    await expect(sidebar(page).getByRole('link', { name: new RegExp(c.subject) })).toBeVisible()

    await page.getByRole('button', { name: 'Merge', exact: true }).click()
    await dialog.getByText(b.subject).click()
    await expect(dialog.getByText(/will be closed and its messages will move into #\d+/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Merge tickets' }).click()
    await expect(page.getByText(/Merged into/)).toBeVisible()
    await page.getByRole('link', { name: new RegExp(b.subject) }).first().click()
    await expect(page.getByRole('heading', { name: b.subject })).toBeVisible()
    await expect(thread(page).getByText(`About ${a.subject}.`)).toBeVisible()
  })

  test('cancel and Escape close the merge dialog without changes', async ({ page }) => {
    const t = await newTicket(page, 'customer10@acme.test')
    await signIn(page, 'manager@acme.test', `/tickets/${t.id}`)
    await page.getByRole('button', { name: 'Merge', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
  })

  test('a customer reply appears live, and a mention notifies the teammate', async ({ page }) => {
    const t = await newTicket(page, 'customer11@acme.test')
    const manager = await apiAs(page, 'manager@acme.test')
    const staff = (await (await page.request.get('/api/v1/members/staff', { headers: manager })).json()).staff as {
      userId: string
      name: string
      email?: string
    }[]
    await signIn(page, 'agent1@acme.test', `/tickets/${t.id}`)
    await expect(page.getByRole('heading', { name: t.subject })).toBeVisible()

    const live = unique('Customer follow-up')
    await page.request.post(`/api/v1/tickets/${t.id}/messages`, { headers: t.headers, data: { body: live } })
    await expect(thread(page).getByText(live)).toBeVisible()

    const agent2 = await apiAs(page, 'agent2@acme.test')
    const me = await (await page.request.get('/api/v1/me', { headers: agent2 })).json()
    const name = staff.find((s) => s.userId === me.user.id)!.name
    await page.getByRole('tab', { name: 'Internal note' }).click()
    await page.getByRole('textbox', { name: 'Internal note' }).fill(`@${name} can you take this?`)
    await page.getByRole('button', { name: 'Add internal note' }).click()
    await expect(thread(page).getByText('can you take this?')).toBeVisible()
    await expect
      .poll(async () => {
        const res = await page.request.get('/api/v1/notifications', { headers: agent2 })
        return JSON.stringify(await res.json())
      })
      .toContain(t.id)
  })

  test('a reply with a file shows the attachment', async ({ page }) => {
    const t = await newTicket(page, 'customer12@acme.test')
    await signIn(page, 'agent1@acme.test', `/tickets/${t.id}`)
    await page.getByRole('textbox', { name: /Reply to/ }).fill('Here is the invoice.')
    await page.locator('input[type=file]').setInputFiles({ name: 'invoice.txt', mimeType: 'text/plain', buffer: Buffer.from('total: 42') })
    await page.getByRole('button', { name: 'Send reply' }).click()
    await expect(thread(page).getByText('invoice.txt')).toBeVisible()
  })

  test('breadcrumb and Back lead to the queue', async ({ page }) => {
    const t = await newTicket(page, 'customer13@acme.test')
    await signIn(page, 'agent1@acme.test', '/tickets')
    await page.goto(`/tickets/${t.id}`)
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Tickets' }).click()
    await expect(page).toHaveURL(/\/tickets\?/)
    await page.goBack()
    await expect(page.getByRole('heading', { name: t.subject })).toBeVisible()
  })
})
