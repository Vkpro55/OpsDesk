import { useId, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AttachmentList } from '../components/AttachmentList'
import { FilePicker } from '../components/FilePicker'
import { LiveBadge } from '../components/LiveBadge'
import { SlaBars } from '../components/SlaBadge'
import { StatusBadge } from '../components/StatusBadge'
import { Button } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { Select } from '../components/ui/Select'
import { atLeast, useSession } from '../features/auth/session'
import { Chip } from '../components/ui/Chip'
import { MergeDialog } from '../components/MergeDialog'
import { PresenceDot } from '../components/PresenceDot'
import { typingText, type Typer, type TypingChannel } from '../features/presence/presence'
import { usePresence, useTyping, useViewers } from '../features/presence/usePresence'
import {
  findMentions,
  PRIORITIES,
  priorityLabel,
  type RelateMode,
  staffThread,
  statusLabel,
  type Priority,
  type ReplyState,
  type Ticket,
  type TicketEdit,
} from '../features/tickets/tickets'
import { type StaffMember, useStaff, useTicket } from '../features/tickets/useTickets'
import { capitalize, dateTime, initials, messageTime } from '../lib/format'
import { cn } from '../lib/cn'

export function TicketDetail() {
  const { id } = useParams()
  const { state, missed, reply, replyAction, replying, move, assign, edit, relate, busy, actionError } = useTicket(id!)
  const session = useSession().session!
  const canReassign = atLeast(session.role, 'manager')
  const staff = useStaff()
  const [dialog, setDialog] = useState<RelateMode | null>(null)
  const { typers, notify } = useTyping(id!, session.user.id)
  const viewers = useViewers(id!).filter((v) => v.userId !== session.user.id)
  const presenceOf = usePresence()

  if (state.status === 'loading')
    return (
      <p role="status" className="text-sm text-fg-subtle">
        Loading the ticket…
      </p>
    )
  if (state.status === 'notFound')
    return (
      <p className="text-sm text-fg-muted">
        That ticket doesn't exist. <Link to="/tickets">Back to tickets</Link>
      </p>
    )
  if (state.status === 'error') return <FormError message="We couldn't load this ticket. Refresh the page to try again." />

  const { ticket, items } = state

  return (
    <div className="flex flex-wrap items-start gap-6">
      <section className="flex min-w-0 flex-[999_1_520px] flex-col rounded-lg bg-surface">
        <header className="flex flex-col gap-3 border-b border-border px-8 pt-5 pb-4">
          <nav aria-label="Breadcrumb" className="flex gap-2 text-xs text-fg-subtle">
            <Link to="/tickets" className="text-fg-subtle">
              Tickets
            </Link>
            <span aria-hidden="true">/</span>
            <span>#{ticket.number}</span>
          </nav>
          <div className="flex flex-wrap items-start gap-2">
            <h1 className="flex-1 text-lg font-semibold">{ticket.subject}</h1>
            {ticket.status !== 'closed' && (
              <Button variant="secondary" className="h-8 px-3 text-label" onClick={() => setDialog('merge')}>
                Merge
              </Button>
            )}
            <Button variant="secondary" className="h-8 px-3 text-label" onClick={() => setDialog('link')}>
              Link
            </Button>
          </div>
          {ticket.related?.mergedInto && (
            <p className="rounded-md bg-info-bg px-4 py-3 text-sm text-info-fg">
              Merged into{' '}
              <Link to={`/tickets/${ticket.related.mergedInto.id}`}>
                #{ticket.related.mergedInto.number} {ticket.related.mergedInto.subject}
              </Link>
              . Continue the conversation there.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={ticket.status} audience="staff" />
            <LiveBadge missed={missed} />
            {viewers.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-fg-subtle">
                Also viewing
                {viewers.map((v) => (
                  <span
                    key={v.userId}
                    title={v.name}
                    className="grid size-6 place-items-center rounded-full bg-primary-soft text-overline font-medium text-primary-hover"
                  >
                    <span aria-hidden="true">{initials(v.name)}</span>
                    <span className="sr-only">{v.name}</span>
                  </span>
                ))}
              </span>
            )}
            {ticket.allowedMoves.length > 0 && (
              <>
                <span className="flex-1 text-xs text-fg-subtle">Move to</span>
                {ticket.allowedMoves.map((to) => (
                  <Button key={to} variant="secondary" className="h-8 px-3 text-label" disabled={busy} onClick={() => move(to)}>
                    {statusLabel(to, 'staff')}
                  </Button>
                ))}
              </>
            )}
          </div>
          <FormError message={actionError} />
        </header>

        <ol className="flex flex-col gap-4 px-8 py-6">
          {staffThread(ticket, items).map((row) =>
            row.kind === 'activity' ? (
              <li key={row.id} className="ml-11 text-xs text-fg-subtle">
                {row.text} · {messageTime(row.at)}
              </li>
            ) : (
              <li key={row.id} className="flex gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-soft text-label font-medium text-primary-hover">
                  {initials(row.name)}
                </span>
                <div
                  className={cn(
                    'flex min-w-0 flex-1 flex-col gap-1',
                    row.note && 'rounded-lg border border-warn-border bg-warn-bg px-4 py-3',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{row.name}</span>
                    <span className="text-xs text-fg-subtle">
                      {row.meta ? `${row.meta} · ` : ''}
                      {messageTime(row.at)}
                    </span>
                    {row.note && (
                      <span className="ml-auto text-xs font-medium text-warn-fg">Internal note · hidden from customer</span>
                    )}
                  </div>
                  <p className="text-sm whitespace-pre-wrap">{row.body}</p>
                  <AttachmentList ticketId={ticket.id} attachments={row.attachments} />
                </div>
              </li>
            ),
          )}
        </ol>

        {ticket.status === 'closed' ? (
          <p className="mx-8 mb-6 text-sm text-fg-muted">This ticket is closed. It takes no more replies or notes.</p>
        ) : (
          <>
            <TypingLines typers={typers} />
            <Composer
              requester={ticket.requesterName ?? 'the customer'}
              reply={reply}
              action={replyAction}
              pending={replying}
              onTyping={notify}
              staff={staff}
            />
          </>
        )}
      </section>

      {dialog && <MergeDialog ticket={ticket} initialMode={dialog} relate={relate} onClose={() => setDialog(null)} />}

      <Sidebar
        ticket={ticket}
        categories={session.org.categories}
        edit={edit}
        busy={busy}
        assignee={
          <>
            <Assignee
              ticket={ticket}
              meId={session.user.id}
              staff={canReassign ? staff : null}
              assign={assign}
              busy={busy}
            />
            {ticket.assigneeId && <PresenceDot status={presenceOf(ticket.assigneeId)} className="self-end" />}
          </>
        }
      />
    </div>
  )
}

interface AssigneeProps {
  ticket: Ticket
  meId: string
  // null = agent: may only take an unassigned ticket or drop their own.
  staff: { userId: string; name: string }[] | null
  assign: (assigneeId: string | null) => void
  busy: boolean
}

function Assignee({ ticket, meId, staff, assign, busy }: AssigneeProps) {
  const current = <Field label="Assignee" value={ticket.assigneeName ?? 'Unassigned'} muted={!ticket.assigneeName} />
  if (ticket.status === 'closed') return current

  if (staff) {
    const options = ticket.assigneeId && !staff.some((s) => s.userId === ticket.assigneeId)
      ? [...staff, { userId: ticket.assigneeId, name: ticket.assigneeName ?? 'Unknown' }]
      : staff
    return (
      <SelectField label="Assignee" value={ticket.assigneeId ?? ''} disabled={busy} onChange={(v) => assign(v || null)}>
        <option value="">Unassigned</option>
        {options.map((s) => (
          <option key={s.userId} value={s.userId}>
            {s.userId === meId ? `${s.name} (you)` : s.name}
          </option>
        ))}
      </SelectField>
    )
  }

  const action = !ticket.assigneeId
    ? { label: 'Assign to me', to: meId }
    : ticket.assigneeId === meId
      ? { label: 'Unassign', to: null }
      : null
  return (
    <>
      {current}
      {action && (
        <Button variant="secondary" disabled={busy} onClick={() => assign(action.to)}>
          {action.label}
        </Button>
      )}
    </>
  )
}

interface ComposerProps {
  requester: string
  reply: ReplyState
  action: (form: FormData) => void
  pending: boolean
  onTyping: (channel: TypingChannel) => void
  staff: StaffMember[]
}

function TypingLines({ typers }: { typers: Typer[] }) {
  const reply = typingText(typers, 'public')
  const note = typingText(typers, 'internal')
  return (
    <div aria-live="polite" className="mx-8 mb-2 flex flex-col gap-1 text-xs empty:hidden">
      {reply && <span className="text-fg-subtle">{reply}</span>}
      {note && <span className="font-medium text-warn-fg">{note}</span>}
    </div>
  )
}

// Posting a note as a public reply is the worst bug this screen can have, so the
// note mode changes the whole box: yellow, its own label and its own button text.
function Composer({ requester, reply, action, pending, onTyping, staff }: ComposerProps) {
  const [mode, setMode] = useState<'public' | 'internal'>('public')
  const note = mode === 'internal'
  const textId = useId()

  const tab = (value: typeof mode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      onClick={() => setMode(value)}
      className={cn(
        '-mb-px h-10 border-b-2 px-3 text-sm',
        mode === value ? 'border-primary font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
      )}
    >
      {label}
    </button>
  )

  return (
    <form
      action={(form) => {
        if (note) for (const id of findMentions(String(form.get('body') ?? ''), staff)) form.append('mentions', id)
        action(form)
      }}
      className={cn(
        'mx-8 mb-6 flex flex-col rounded-lg border',
        note ? 'border-warn-border bg-warn-bg' : 'border-border-input bg-surface',
      )}
    >
      <input type="hidden" name="visibility" value={mode} />
      <div role="tablist" aria-label="Message type" className="flex gap-1 border-b border-border px-2">
        {tab('public', 'Reply')}
        {tab('internal', 'Internal note')}
      </div>
      <label htmlFor={textId} className="sr-only">
        {note ? 'Internal note' : `Reply to ${requester}`}
      </label>
      <textarea
        id={textId}
        name="body"
        required
        rows={3}
        maxLength={10_000}
        defaultValue={reply.body}
        onInput={() => onTyping(mode)}
        placeholder={note ? 'Write a note only your team can see… Type @Name to notify a teammate.' : `Reply to ${requester}…`}
        className="resize-none bg-transparent px-4 py-3 text-base"
      />
      <div className="flex items-center gap-2 border-t border-border px-3 py-2">
        <FilePicker variant="button" />
        <span className={cn('flex-1 text-xs', note ? 'font-medium text-warn-fg' : 'text-fg-subtle')}>
          {note ? 'Internal note · hidden from customer' : `${capitalize(requester)} will see this reply`}
        </span>
        <Button type="submit" disabled={pending}>
          {pending ? 'Sending…' : note ? 'Add internal note' : 'Send reply'}
        </Button>
      </div>
      <div className="px-3 pb-2 empty:hidden">
        <FormError message={reply.formError ?? reply.fieldErrors.body} />
      </div>
    </form>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-overline font-semibold tracking-[0.04em] text-fg-subtle uppercase">{title}</h2>
      {children}
    </section>
  )
}

function Field({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-fg-muted">{label}</span>
      <span className={cn('text-right font-medium', muted && 'font-normal text-fg-subtle')}>{value}</span>
    </div>
  )
}

interface SelectFieldProps {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
  children: ReactNode
}

// Changes save as soon as a new option is picked.
function SelectField({ label, value, disabled, onChange, children }: SelectFieldProps) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="text-fg-muted">{label}</span>
      <Select className="max-w-48 min-w-0" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {children}
      </Select>
    </label>
  )
}

function Tags({ tags, edit, busy }: { tags: string[]; edit: (change: TicketEdit) => void; busy: boolean }) {
  // The server lowercases and trims too; doing it here only skips a pointless request.
  const add = (form: FormData) => {
    const tag = String(form.get('tag') ?? '').trim().toLowerCase()
    if (tag && !tags.includes(tag)) edit({ tags: [...tags, tag] })
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-fg-muted">Tags</span>
      <ul className="flex flex-wrap gap-2">
        {tags.map((t) => (
          <Chip key={t} label={t} disabled={busy} onRemove={() => edit({ tags: tags.filter((x) => x !== t) })} />
        ))}
        {tags.length === 0 && <li className="text-fg-subtle">None</li>}
      </ul>
      <form action={add} className="flex gap-2">
        <input
          name="tag"
          aria-label="New tag"
          placeholder="Add a tag"
          required
          maxLength={30}
          className="h-10 min-w-0 flex-1 rounded-md border border-border-input bg-surface px-2 text-base text-fg"
        />
        <Button type="submit" variant="secondary" disabled={busy}>
          + Add
        </Button>
      </form>
    </div>
  )
}

interface SidebarProps {
  ticket: Ticket
  categories: string[]
  edit: (change: TicketEdit) => void
  busy: boolean
  assignee: ReactNode
}

function Sidebar({ ticket, categories, edit, busy, assignee }: SidebarProps) {
  const links = ticket.related?.links ?? []
  const categoryOptions = categories.includes(ticket.category) ? categories : [...categories, ticket.category]
  return (
    <aside className="flex flex-[1_1_280px] flex-col gap-6 rounded-lg bg-surface p-6 lg:max-w-90">
      <Section title="Requester">
        <span className="text-sm font-medium">{ticket.requesterName ?? 'Unknown'}</span>
      </Section>
      {ticket.sla && (
        <Section title={`SLA · ${priorityLabel(ticket.priority, 'staff')}`}>
          <div className="flex flex-col gap-3">
            <SlaBars sla={ticket.sla} />
            <span className="text-xs text-fg-subtle">Business hours only. Pauses while waiting on customer.</span>
          </div>
        </Section>
      )}
      <Section title="Details">
        {assignee}
        <SelectField
          label="Priority"
          value={ticket.priority}
          disabled={busy}
          onChange={(v) => edit({ priority: v as Priority })}
        >
          {PRIORITIES.toReversed().map((p) => (
            <option key={p.value} value={p.value}>
              {p.code} · {p.label}
            </option>
          ))}
        </SelectField>
        <SelectField label="Category" value={ticket.category} disabled={busy} onChange={(v) => edit({ category: v })}>
          {categoryOptions.map((c) => (
            <option key={c} value={c}>
              {capitalize(c)}
            </option>
          ))}
        </SelectField>
        <Tags tags={ticket.tags} edit={edit} busy={busy} />
      </Section>
      <Section title="Linked tickets">
        {links.length === 0 && <span className="text-sm text-fg-subtle">None</span>}
        <ul className="flex flex-col gap-1 empty:hidden">
          {links.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 text-sm">
              <Link to={`/tickets/${t.id}`} className="min-w-0 truncate">
                #{t.number} {t.subject}
              </Link>
              <StatusBadge status={t.status} audience="staff" />
            </li>
          ))}
        </ul>
      </Section>
      <p className="text-xs text-fg-subtle">Created {dateTime(ticket.createdAt)}</p>
    </aside>
  )
}
