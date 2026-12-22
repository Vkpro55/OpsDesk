import { expect, test } from '@playwright/test'
import { apiAs, at, inviteLink, PASSWORD, signIn, unique } from './helpers.ts'

test.describe('sign in', () => {
  test('signed out, any app page goes to sign in', async ({ page }) => {
    for (const path of ['/', '/tickets', '/settings', '/portal']) {
      await page.goto(path)
      await expect(page).toHaveURL('/signin')
    }
  })

  test('empty form is not sent', async ({ page }) => {
    let sent = false
    page.on('request', (r) => {
      if (r.url().endsWith('/auth/login')) sent = true
    })
    await page.goto('/signin')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByLabel('Work email')).toBeFocused()
    expect(sent).toBe(false)
  })

  test('wrong password or unknown email: one message, email kept, password cleared', async ({ page }) => {
    await page.goto('/signin')
    for (const email of ['owner@acme.test', 'nobody@acme.test']) {
      await page.getByLabel('Work email').fill(email)
      await page.getByLabel('Password').fill('wrong-password')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByText("That email and password don't match.")).toBeVisible()
      await expect(page.getByLabel('Work email')).toHaveValue(email)
      await expect(page.getByLabel('Password')).toHaveValue('')
      await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true')
    }
  })

  test('server unreachable or failing shows a form error', async ({ page }) => {
    await page.goto('/signin')
    await page.getByLabel('Work email').fill('owner@acme.test')

    await page.route('**/api/v1/auth/login', (r) => r.abort())
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toHaveText("Can't reach the server. Check your connection and try again.")

    await page.unroute('**/api/v1/auth/login')
    await page.route('**/api/v1/auth/login', (r) => r.fulfill({ status: 500, body: 'oops' }))
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toHaveText('Something went wrong. Please try again.')
  })

  test('button is disabled while signing in', async ({ page }) => {
    await page.goto('/signin')
    await page.route('**/api/v1/auth/login', async (r) => {
      await new Promise((done) => setTimeout(done, 500))
      await r.continue()
    })
    await page.getByLabel('Work email').fill('agent1@acme.test')
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('button', { name: 'Signing in…' })).toBeDisabled()
    await expect(page).toHaveURL(at('/tickets'))
  })

  test('staff land on the queue, customers on the portal, and a reload keeps the session', async ({ page }) => {
    for (const [email, url] of [
      ['agent1@acme.test', '/tickets'],
      ['customer1@acme.test', '/portal'],
    ]) {
      await page.context().clearCookies()
      await page.goto('/signin')
      await page.getByLabel('Work email').fill(email)
      await page.getByLabel('Password').fill(PASSWORD)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page).toHaveURL(at(url))
      await page.reload()
      await expect(page).toHaveURL(at(url))
      await expect(page.getByText('Acme Cloud').first()).toBeVisible()
    }
  })

  test('signed in, the sign-in and sign-up pages send you to the app', async ({ page }) => {
    await signIn(page, 'agent1@acme.test', '/signin')
    await expect(page).toHaveURL(at('/tickets'))
    await page.goto('/signup')
    await expect(page).toHaveURL(at('/tickets'))
  })

  test('back after signing in does not show the sign-in form', async ({ page }) => {
    await page.goto('/signin')
    await page.getByLabel('Work email').fill('agent1@acme.test')
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(at('/tickets'))
    await page.goBack()
    await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0)
  })

  test('sign out ends the session and closes the live connection', async ({ page }) => {
    for (const [email, url] of [
      ['agent1@acme.test', '/tickets'],
      ['customer1@acme.test', '/portal'],
    ]) {
      const socket = page.waitForEvent('websocket', (ws) => ws.url().includes('/socket.io/'))
      await signIn(page, email, url)
      const ws = await socket
      await page.getByRole('button', { name: 'Sign out' }).click()
      await expect.poll(() => ws.isClosed()).toBe(true)
      await expect(page).toHaveURL('/signin')
      await page.goto(url)
      await expect(page).toHaveURL('/signin')
    }
  })

  test('an unknown address shows a not-found page', async ({ page }) => {
    await page.goto('/no-such-page')
    await expect(page.getByText(/not found/i)).toBeVisible()
  })
})

test.describe('create organization', () => {
  test('new org: owner lands on an empty queue', async ({ page }) => {
    const id = unique('org')
    await page.goto('/signup')
    await page.getByLabel('Organization name').fill(`Org ${id}`)
    await page.getByLabel('Your name').fill('Asha Owner')
    await page.getByLabel('Work email').fill(`${id}@example.test`)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: /create/i }).click()
    await expect(page).toHaveURL(at('/tickets'))
    await expect(page.getByText(`Org ${id}`).first()).toBeVisible()
    await expect(page.getByText(/no tickets/i)).toBeVisible()
  })

  test('taken email is shown on the email field, values kept', async ({ page }) => {
    await page.goto('/signup')
    await page.getByLabel('Organization name').fill('Dup Org')
    await page.getByLabel('Your name').fill('Dup')
    await page.getByLabel('Work email').fill('owner@acme.test')
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: /create/i }).click()
    await expect(page.getByLabel('Work email')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel('Organization name')).toHaveValue('Dup Org')
  })

  test('short password is stopped by the browser', async ({ page }) => {
    let sent = false
    page.on('request', (r) => {
      if (r.url().endsWith('/auth/signup')) sent = true
    })
    await page.goto('/signup')
    await page.getByLabel('Organization name').fill('Short')
    await page.getByLabel('Your name').fill('Short')
    await page.getByLabel('Work email').fill(`${unique('short')}@example.test`)
    await page.getByLabel('Password').fill('abc')
    await page.getByRole('button', { name: /create/i }).click()
    await expect(page.getByLabel('Password')).toBeFocused()
    expect(sent).toBe(false)
  })

  test('links between sign in and sign up, and back', async ({ page }) => {
    await page.goto('/signin')
    await page.getByRole('link', { name: 'Create an organization' }).click()
    await expect(page).toHaveURL('/signup')
    await page.getByRole('link', { name: 'Sign in' }).click()
    await expect(page).toHaveURL('/signin')
    await page.goBack()
    await expect(page).toHaveURL('/signup')
  })
})

test.describe('accept invite', () => {
  test('unknown token says the invite is no longer valid', async ({ page }) => {
    await page.goto('/invite/not-a-real-token')
    await expect(page.getByRole('heading', { name: 'This invite is no longer valid' })).toBeVisible()
  })

  test('server failure says something went wrong', async ({ page }) => {
    await page.route('**/api/v1/invites/*', (r) => r.fulfill({ status: 500, body: '' }))
    await page.goto('/invite/whatever')
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible()
  })

  test('new person joins as agent, then the link is used up', async ({ page }) => {
    const email = `${unique('agent')}@example.test`
    const headers = await apiAs(page, 'owner@acme.test')
    const res = await page.request.post('/api/v1/members/invites', { headers, data: { email, role: 'agent' } })
    expect(res.status()).toBe(201)
    await page.context().clearCookies()

    const link = await inviteLink(email)
    await page.goto(link)
    await expect(page.getByRole('heading', { name: 'Join Acme Cloud' })).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue(email)
    await page.getByLabel('Your name').fill('New Agent')
    await page.getByLabel('Set a password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Accept and join' }).click()
    await expect(page).toHaveURL(at('/tickets'))

    await page.context().clearCookies()
    await page.goto(link)
    await expect(page.getByRole('heading', { name: 'This invite is no longer valid' })).toBeVisible()
  })

  test('someone with an account uses their password; a wrong one is an error', async ({ page }) => {
    const headers = await apiAs(page, 'owner@globex.test')
    const res = await page.request.post('/api/v1/members/invites', {
      headers,
      data: { email: 'customer2@acme.test', role: 'customer' },
    })
    expect(res.status()).toBe(201)
    await page.context().clearCookies()

    await page.goto(await inviteLink('customer2@acme.test'))
    await expect(page.getByLabel('Your name')).toHaveCount(0)
    await page.getByLabel('Your password').fill('wrong-password')
    await page.getByRole('button', { name: 'Accept and join' }).click()
    await expect(page.getByLabel('Your password')).toHaveAttribute('aria-invalid', 'true')
    await page.getByLabel('Your password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Accept and join' }).click()
    await expect(page).toHaveURL('/portal')
    await expect(page.getByText('Globex Retail').first()).toBeVisible()
  })
})
