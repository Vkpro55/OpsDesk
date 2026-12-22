# Frontend conventions

Read before any change in `client/`. Agreed 2026-11-27.

## Source of truth for design
- Designs: https://claude.ai/artifact/7AqWfrb27FowQU18bvuJqi (pages: Auth, Staff app, Customer portal, System states, Shared parts).
- Follow the design over ticket wording (e.g. primary is indigo `#4F46E5`, not black).
- Font: Inter 400/500/600 (Google Fonts link in `index.html`).

## Design system (`client/src/index.css`)
- Tailwind v4 `@theme`. Default palette is disabled (`--color-*: initial`): only semantic tokens exist, so `bg-indigo-600` won't compile. Need a new color → add a token.
- Colors are exact design hexes (Tailwind v4's own palette differs from the design).
- Tokens: `primary`, `primary-hover`, `primary-soft`, `on-primary`, `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`, `border`, `border-strong`, `border-input`, `surface`, `canvas`, `danger`, `danger-fg`, badge tones `info|progress|neutral|ok|warn|bad` as `-bg`/`-fg`, plus `warn-border` (internal notes), `warn-dot` and `info-dot` (notification dots).
- Custom type: `text-label` (13/18), `text-overline` (11/16). Shadows: `shadow-card`, `shadow-popover` (notification panel).
- Spacing, radius, other text sizes: Tailwind defaults (they already match the design). Don't redefine.
- Focus ring is global in `@layer base`. Don't add per-component focus styles.

## Code rules
- Pure React. No UI/form/class libraries (no shadcn, react-hook-form, clsx). `react-router-dom` is allowed. Dev-only: `vitest`.
- Error tracking (11.1): `@sentry/react`, set up in `lib/sentry.ts` (first import of `main.tsx`) only when `VITE_SENTRY_DSN` is set at build time. Uncaught render errors go through `createRoot`'s `onUncaughtError`; the session adds only user and org ids. `ApiError` carries the server's `requestId`, which becomes a tag. Source maps are uploaded and deleted by `@sentry/vite-plugin` only when `SENTRY_AUTH_TOKEN` is set.
- One exception: Google Identity Services script, loaded on demand by `lib/googleIdentity.ts` (no npm package). Google renders its own button (branding rules), so it can't use our `Button`. No `VITE_GOOGLE_CLIENT_ID` → the button hides.
- Repeated class strings belong in a component, not in tokens.
- Layers:
  - `lib/` pure functions (`api.ts` fetch wrapper → `ApiError`; `formErrors.ts` error → form state; `cn.ts`).
  - `features/<name>/` logic: actions `(FormData) → Promise<state>`, hooks, context. No JSX styling.
  - `components/ui/` presentational primitives (Button, Input, Card, FormError). Props in, markup out, no fetching.
  - `components/` shared composites (AuthLayout, StaffLayout, Sidebar, PageHeader).
- Session: the access token lives in `lib/api.ts` (sent as Bearer, refreshed once on 401). `Session` = `GET /me` (`user`, `org`, `role`), restored on reload via the refresh cookie. Role is for showing/hiding only; the server checks it.
- Customer portal: `PortalLayout` (top bar, no sidebar) at `/portal`, `/portal/new`, `/portal/tickets/:id`. Customers who open a staff URL go to `/portal`; staff who open a portal URL go to `/tickets`. `StatusBadge` and the status/priority labels in `features/tickets/tickets.ts` are shared by both apps.
- Staff nav: `features/staff/nav.ts` is the one list of pages + minimum role. A new staff page = one entry there + one `<Route>` inside `StaffLayout`. Pages not built yet stay out of the list.
  - `pages/` thin: wire a feature hook to UI.
- Forms: React 19 `useActionState` + `<form action>`, uncontrolled inputs read via `FormData`. Native validation attributes (`required`, `type="email"`, `minLength`). Echo submitted values (never passwords) back as `defaultValue`, because React resets forms after an action.
- Disable the submit button while `pending`.
- Errors: API `{ error: { code, message, details } }`. Field errors from zod `details[].path[0]`, plus code→field map in `formErrors.ts` (e.g. `EMAIL_TAKEN`→email). Anything else → `<FormError>`.
- Accessibility: every input has a label, `aria-invalid` + `aria-describedby` on error, `role="alert"` on form errors, inputs at 16px font (no iOS zoom), touch targets ≥40px.
- Add only components/variants the current screen uses. No Storybook, no generic Form abstraction.
- Not built yet → hide it (no dead buttons): forgot password.
- Non-form submits (e.g. Google credential) go through the same `useActionState` action: build `FormData` from the form ref, add the extra field, dispatch inside `startTransition`. One state, one pending flag.
- Tests: vitest on pure logic (`lib/`, `features/*/actions`), stub `fetch`. No render tests unless asked.
- End-to-end: Playwright in `client/e2e/*.e2e.ts` (not `.spec`/`.test`, or vitest picks them up), one file per area, run with `npm run e2e`. Each test signs in through the API (`helpers.ts` `signIn`): refresh tokens rotate, so a saved session can't be shared. Invite links come from the worker's logged email (`inviteLink`). Cover the empty, error (`page.route` abort/500), back-button and role cases, not only the happy path.
- Session edges: `/signin` and `/signup` sit in `GuestOnly` (a session goes to `/`); auth forms navigate with `replace`. `SignOutButton` (staff sidebar, portal header; not in the design) calls `signOut()`, which also closes the socket (`closeSocket`), or the next user in the tab would get the old one's events. Unknown paths render `NotFound`.
- Dev API: Vite proxies `/api` and `/socket.io` (websocket) → `http://localhost:4000` (same origin, so the refresh cookie works).
- Staff header: `StaffLayout` has a sticky top bar with `NotificationBell` (a native `popover`: the browser does Escape, outside click and the top layer). Notes turn `@Full Name` into `mentions` with `findMentions` against `GET /members/staff`.
- Real time: `lib/socket.ts` holds the app's one socket; components use it only through `hooks/useSocket.ts` (`useSocketConnected`, `useSocketEvent`, `useTicketChannel`). Live events merge into REST state by `seq` with pure functions in `features/tickets/tickets.ts` (`applyLiveEvent`, `upsertQueueRow`). Events are listed in `docs/socket-events.md`.
- Files: `FilePicker` is a native `<input type="file" name="files">` (so files ride in the form's FormData), with chips and the same rules as the server (`fileProblem`). Forms with files go out as multipart via `postForm`; downloads use `getBlob` (the token can't ride on a plain link) in `downloadAttachment`. `AttachmentList` shows a message's files; `attachment:updated` patches their status (`applyAttachmentUpdate`).
- Ticket queue filters (8.2): the URL query string is the state, and the Previous/Next cursor stack is in the history entry (`location.state.pages`), so Back from a ticket returns to the same page (`features/tickets/filters.ts`: `filtersFrom`, `pageSearch`, `matchesFilters` for live rows). Keys are exactly `GET /tickets`'s. A bare `/tickets` opens All open; `?all` means no filters. Tabs = built-in views (fixed objects) + saved views; the active tab is the one whose filters equal the URL's. `FilterBar` chips open `Dropdown` (native popover placed under its button). `HeaderSearch` in the staff header sets `q` after 300 ms.
- Charts (Analytics, 9.3): plain divs with Tailwind tokens; bar length/height and heatmap shade via inline `width`/`height`/`opacity` from data (no chart library). `components/Panel.tsx` has `Stat` and `Panel`, shared by the SLA and Analytics screens.
- Report screens (Analytics, SLA): the range is `?range=` (reload and Back keep it). Data comes from `hooks/usePolledGet.ts` (load, poll, refetch on reconnect, `refresh()` for socket events); an answer for a URL no longer on screen is dropped, so a slow earlier range never replaces a newer one.
