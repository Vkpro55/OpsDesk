import { useActionState, useEffect, useId, useRef, useState } from 'react'
import { rankCandidates, statusLabel, type RelateMode, type Ticket } from '../features/tickets/tickets'
import { useCandidates } from '../features/tickets/useTickets'
import { Button } from './ui/Button'
import { FormError } from './ui/FormError'
import { Tabs } from './ui/Tabs'

interface Props {
  ticket: Ticket
  initialMode: RelateMode
  relate: (mode: RelateMode, otherId: string) => Promise<string | undefined>
  onClose: () => void
}

// Native <dialog> + showModal(): focus trap, Esc and backdrop come from the browser.
export function MergeDialog({ ticket, initialMode, relate, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState(initialMode)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string>()
  const candidates = useCandidates(ticket.requesterId, mode)
  const titleId = useId()
  const searchId = useId()

  useEffect(() => {
    ref.current!.showModal()
  }, [])

  const [error, action, pending] = useActionState(async (_prev: string | undefined, form: FormData) => {
    const err = await relate(mode, String(form.get('other')))
    if (!err) ref.current!.close()
    return err
  }, undefined)

  const list = candidates && 'items' in candidates ? rankCandidates(ticket, candidates.items, search, mode) : []
  const target = list.find((t) => t.id === picked)
  // The state machine has no in_progress → closed, and merging closes the source.
  const blocked = mode === 'merge' && !ticket.allowedMoves.includes('closed')

  const explanation = blocked
    ? "An in-progress ticket can't be closed, so it can't be merged yet. Move it to Open or Resolved first."
    : mode === 'merge'
      ? `#${ticket.number} will be closed and its messages will move into ${target ? `#${target.number}` : 'the ticket you pick'}. Tags are combined. This can't be undone. Only tickets from the same requester can be merged; use Link as related for others.`
      : 'Both tickets stay as they are and show each other under Linked tickets.'

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={titleId}
      className="m-auto w-full max-w-lg rounded-lg bg-surface p-0 text-fg shadow-card backdrop:bg-fg/40"
    >
      <form action={action} className="flex flex-col gap-4 p-6">
        <h2 id={titleId} className="text-lg font-semibold">
          Merge or link #{ticket.number}
        </h2>
        <Tabs
          label="Action"
          tabs={[
            { id: 'merge', label: 'Merge' },
            { id: 'link', label: 'Link as related' },
          ]}
          active={mode}
          onChange={setMode}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={searchId} className="text-label font-medium">
            Find a ticket
          </label>
          <input
            id={searchId}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by ID or subject"
            className="h-10 rounded-md border border-border-input bg-surface px-3 text-base"
          />
        </div>

        <fieldset className="flex max-h-72 flex-col overflow-y-auto rounded-md border border-border">
          <legend className="sr-only">{mode === 'merge' ? 'Ticket to merge into' : 'Ticket to link'}</legend>
          {!candidates && (
            <p role="status" className="p-3 text-sm text-fg-subtle">
              Loading tickets…
            </p>
          )}
          {candidates && 'error' in candidates && (
            <p className="p-3 text-sm text-danger-fg">We couldn't load tickets. Close this and try again.</p>
          )}
          {candidates && 'items' in candidates && list.length === 0 && (
            <p className="p-3 text-sm text-fg-subtle">
              {mode === 'merge' && !search ? 'This requester has no other open tickets.' : 'No matching tickets.'}
            </p>
          )}
          {list.map((t) => (
            <label
              key={t.id}
              className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-border px-3 py-2 last:border-b-0 hover:bg-canvas"
            >
              <input
                type="radio"
                name="other"
                value={t.id}
                required
                checked={picked === t.id}
                onChange={() => setPicked(t.id)}
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">
                  #{t.number} · {t.subject}
                </span>
                <span className="text-xs text-fg-subtle">
                  {statusLabel(t.status, 'staff')} ·{' '}
                  {t.requesterId === ticket.requesterId ? 'Same requester' : (t.requesterName ?? 'Unknown')}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        <p className="rounded-md bg-canvas px-4 py-3 text-sm text-fg-muted">{explanation}</p>
        <FormError message={error} />

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => ref.current!.close()}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || blocked}>
            {pending ? 'Saving…' : mode === 'merge' ? 'Merge tickets' : 'Link tickets'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
