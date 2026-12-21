import { useId } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AttachmentList } from '../components/AttachmentList'
import { FilePicker } from '../components/FilePicker'
import { LiveBadge } from '../components/LiveBadge'
import { StatusBadge } from '../components/StatusBadge'
import { Button, LinkButton } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { PresenceDot } from '../components/PresenceDot'
import { useSession } from '../features/auth/session'
import { typingText } from '../features/presence/presence'
import { usePresence, useTyping } from '../features/presence/usePresence'
import { customerThread, PORTAL_TABS, priorityLabel } from '../features/tickets/tickets'
import { useTicket } from '../features/tickets/useTickets'
import { capitalize, messageTime, shortDate } from '../lib/format'
import { cn } from '../lib/cn'

export function CustomerTicket() {
  const { id } = useParams()
  const meId = useSession().session!.user.id
  const { state, missed, reply, replyAction, replying, move, busy, actionError } = useTicket(id!)
  const replyId = useId()
  const { typers, notify } = useTyping(id!, meId)
  const ticket = state.status === 'ready' ? state.ticket : null
  const handler = ticket && PORTAL_TABS.open.some((s) => s === ticket.status) && ticket.assigneeId ? ticket : null
  // Refetch when the assignee changes: a customer only gets presence for their own agents.
  const presenceOf = usePresence(handler?.assigneeId)
  const typing = typingText(typers, 'public')

  return (
    <main className="mx-auto flex w-full max-w-190 flex-col gap-6 px-4 py-8">
      <Link to="/portal" className="text-label">
        ← My tickets
      </Link>

      {state.status === 'loading' && (
        <p role="status" className="text-sm text-fg-subtle">
          Loading the ticket…
        </p>
      )}
      {state.status === 'notFound' && (
        <p className="text-sm text-fg-muted">We couldn't find that ticket. It may have been opened by someone else.</p>
      )}
      {state.status === 'error' && <FormError message="We couldn't load this ticket. Refresh the page to try again." />}

      {state.status === 'ready' && (
        <>
          <header className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold">{state.ticket.subject}</h1>
            <div className="flex flex-wrap items-center gap-2 text-label text-fg-subtle">
              <StatusBadge status={state.ticket.status} audience="customer" />
              <span>
                #{state.ticket.number} · {capitalize(state.ticket.category)} ·{' '}
                {priorityLabel(state.ticket.priority, 'customer')} · Opened {shortDate(state.ticket.createdAt)}
              </span>
              <LiveBadge missed={missed} />
            </div>
            {handler && (
              <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
                {handler.assigneeName ?? 'An agent'} is handling your ticket
                <PresenceDot status={presenceOf(handler.assigneeId)} />
              </p>
            )}
          </header>

          {state.ticket.related?.mergedInto && (
            <p className="rounded-md bg-info-bg px-4 py-3 text-sm text-info-fg">
              We merged this ticket into{' '}
              <Link to={`/portal/tickets/${state.ticket.related.mergedInto.id}`}>
                #{state.ticket.related.mergedInto.number}
              </Link>
              , together with your other request about the same problem. Please continue there.
            </p>
          )}

          <ol className="flex flex-col gap-5">
            {customerThread(state.ticket, state.items, meId).map((row) =>
              row.kind === 'activity' ? (
                <li key={row.id} className="text-center text-xs text-fg-subtle">
                  {row.text} · {messageTime(row.at)}
                </li>
              ) : (
                <li
                  key={row.id}
                  className={cn(
                    'flex max-w-[80%] flex-col gap-1 px-4 py-3',
                    row.mine
                      ? 'self-end rounded-[12px_12px_4px_12px] bg-primary-soft'
                      : 'self-start rounded-[12px_12px_12px_4px] bg-surface',
                  )}
                >
                  <span className="flex gap-2 text-label">
                    <span className="font-medium">{row.name}</span>
                    <span className="text-fg-subtle">{messageTime(row.at)}</span>
                  </span>
                  <p className="whitespace-pre-wrap">{row.body}</p>
                  <AttachmentList ticketId={state.ticket.id} attachments={row.attachments} />
                </li>
              ),
            )}
          </ol>

          {state.ticket.status === 'closed' ? (
            <p className="text-sm text-fg-muted">
              This ticket is closed. Still need help? <Link to="/portal/new">Open a new ticket</Link>.
            </p>
          ) : (
            <>
              <p aria-live="polite" className="-mb-4 text-xs text-fg-subtle empty:hidden">
                {typing}
              </p>
              <form action={replyAction} className="flex flex-col rounded-lg border border-border-input bg-surface">
                <label htmlFor={replyId} className="px-4 pt-3 text-label font-medium">
                  Reply
                </label>
                <textarea
                  id={replyId}
                  name="body"
                  required
                  rows={3}
                  maxLength={10_000}
                  placeholder="Write your reply…"
                  defaultValue={reply.body}
                  onInput={() => notify('public')}
                  className="resize-none px-4 py-2 text-base"
                />
                <div className="flex items-start gap-2 border-t border-border px-3 py-2">
                  <div className="flex-1">
                    <FilePicker variant="button" />
                  </div>
                  <Button type="submit" disabled={replying}>
                    {replying ? 'Sending…' : 'Send reply'}
                  </Button>
                </div>
              </form>
            </>
          )}
          <FormError message={reply.formError ?? reply.fieldErrors.body} />

          {state.ticket.allowedMoves.includes('open') && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-fg-muted">
              <span className="flex-1">We marked this as resolved. Still not fixed? Reopen it, or just reply.</span>
              <Button variant="secondary" onClick={() => move('open')} disabled={busy}>
                Reopen
              </Button>
            </div>
          )}
          <FormError message={actionError} />
        </>
      )}

      {state.status === 'notFound' && (
        <LinkButton to="/portal" variant="secondary" className="self-start">
          Back to my tickets
        </LinkButton>
      )}
    </main>
  )
}
