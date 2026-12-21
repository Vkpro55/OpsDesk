import type { ReactNode } from 'react'
import { chipText, dayOf, dayStart, list, type FilterKey, type Filters } from '../features/tickets/filters'
import { PRIORITIES, STATUSES, statusLabel } from '../features/tickets/tickets'
import { capitalize } from '../lib/format'
import { cn } from '../lib/cn'
import { Button } from './ui/Button'
import { Dropdown } from './ui/Dropdown'
import { Input } from './ui/Input'
import { Select } from './ui/Select'

interface Props {
  filters: Filters
  onChange: (next: Filters) => void
  staff: { userId: string; name: string }[]
  categories: string[]
  meId: string
}

const CHIPS: { key: FilterKey; label: string; clears: FilterKey[] }[] = [
  { key: 'status', label: 'Status', clears: ['status'] },
  { key: 'priority', label: 'Priority', clears: ['priority'] },
  { key: 'assignee', label: 'Assignee', clears: ['assignee'] },
  { key: 'category', label: 'Category', clears: ['category'] },
  { key: 'tags', label: 'Tags', clears: ['tags'] },
  { key: 'createdFrom', label: 'Date range', clears: ['createdFrom', 'createdTo'] },
  { key: 'slaState', label: 'SLA status', clears: ['slaState'] },
]

const without = (f: Filters, keys: FilterKey[]) =>
  Object.fromEntries(Object.entries(f).filter(([k]) => !keys.includes(k as FilterKey))) as Filters

const check = 'flex min-h-10 items-center gap-2 text-sm'

// Filter chips: a set filter shows its value and ×; an unset one is a dashed "Label ▾".
// Each opens a small form; applying it rewrites that filter in the URL.
export function FilterBar({ filters, onChange, staff, categories, meId }: Props) {
  const names = new Map(staff.map((s) => [s.userId, s.name]))
  const set = (keys: FilterKey[], values: Filters) => {
    const kept = Object.fromEntries(Object.entries(values).filter(([, v]) => v))
    onChange({ ...without(filters, keys), ...kept })
  }
  const anySet = CHIPS.some((c) => chipText(c.key, filters, names, meId)) || filters.q

  const editor = (key: FilterKey, close: () => void): ReactNode => {
    const apply = (values: Filters) => {
      set(CHIPS.find((c) => c.key === key)!.clears, values)
      close()
    }
    const csv = (form: FormData, name: string) => form.getAll(name).map(String).join(',')
    // Remount when the URL changes, so defaults show the current value.
    const formKey = JSON.stringify(filters)
    switch (key) {
      case 'status':
        return (
          <form key={formKey} action={(f) => apply({ status: csv(f, 'status') })} className="flex flex-col">
            {STATUSES.map((s) => (
              <label key={s} className={check}>
                <input type="checkbox" name="status" value={s} defaultChecked={list(filters.status).includes(s)} />
                {statusLabel(s, 'staff')}
              </label>
            ))}
            <Button type="submit" className="mt-2">Apply</Button>
          </form>
        )
      case 'priority':
        return (
          <form key={formKey} action={(f) => apply({ priority: csv(f, 'priority') })} className="flex flex-col">
            {[...PRIORITIES].reverse().map((p) => (
              <label key={p.value} className={check}>
                <input type="checkbox" name="priority" value={p.value} defaultChecked={list(filters.priority).includes(p.value)} />
                {p.code} · {p.label}
              </label>
            ))}
            <Button type="submit" className="mt-2">Apply</Button>
          </form>
        )
      case 'assignee':
        return (
          <form key={formKey} action={(f) => apply({ assignee: String(f.get('assignee')) })} className="flex flex-col gap-2">
            <Select name="assignee" aria-label="Assignee" defaultValue={filters.assignee ?? ''}>
              <option value="">Anyone</option>
              <option value="me">Me</option>
              <option value="none">Unassigned</option>
              {staff
                .filter((s) => s.userId !== meId)
                .map((s) => (
                  <option key={s.userId} value={s.userId}>
                    {s.name}
                  </option>
                ))}
            </Select>
            <Button type="submit">Apply</Button>
          </form>
        )
      case 'category':
        return (
          <form key={formKey} action={(f) => apply({ category: String(f.get('category')) })} className="flex flex-col gap-2">
            <Select name="category" aria-label="Category" defaultValue={filters.category ?? ''}>
              <option value="">Any category</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {capitalize(c)}
                </option>
              ))}
            </Select>
            <Button type="submit">Apply</Button>
          </form>
        )
      case 'tags':
        return (
          <form
            key={formKey}
            action={(f) =>
              apply({
                tags: String(f.get('tags'))
                  .split(',')
                  .map((t) => t.trim().toLowerCase())
                  .filter(Boolean)
                  .join(','),
              })
            }
            className="flex flex-col gap-2"
          >
            <Input label="Tags" name="tags" hint="Comma-separated. Tickets must have all of them." defaultValue={list(filters.tags).join(', ')} />
            <Button type="submit">Apply</Button>
          </form>
        )
      case 'createdFrom':
        return (
          <form
            key={formKey}
            action={(f) => {
              const from = String(f.get('from'))
              const to = String(f.get('to'))
              apply({ createdFrom: from && dayStart(from), createdTo: to && dayStart(to, 1) })
            }}
            className="flex flex-col gap-2"
          >
            <Input label="Created from" type="date" name="from" defaultValue={filters.createdFrom ? dayOf(filters.createdFrom) : ''} />
            <Input label="Created to" type="date" name="to" defaultValue={filters.createdTo ? dayOf(filters.createdTo, 1) : ''} />
            <Button type="submit">Apply</Button>
          </form>
        )
      case 'slaState':
        return (
          <form key={formKey} action={(f) => apply({ slaState: String(f.get('slaState')) })} className="flex flex-col gap-2">
            <Select name="slaState" aria-label="SLA status" defaultValue={filters.slaState ?? ''}>
              <option value="">Any</option>
              <option value="at_risk">At risk</option>
              <option value="breached">Breached</option>
            </Select>
            <Button type="submit">Apply</Button>
          </form>
        )
      default:
        return null
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {CHIPS.map(({ key, label, clears }) => {
        const text = chipText(key, filters, names, meId)
        return (
          <span
            key={key}
            className={cn(
              'flex h-8 items-center rounded-full border text-xs font-medium',
              text ? 'border-primary-soft bg-primary-soft text-primary' : 'border-dashed border-border-strong bg-surface text-fg-muted',
            )}
          >
            <Dropdown label={label} button={text ?? `${label} ▾`} buttonClassName={cn('h-full', text ? 'pr-1 pl-3' : 'px-3')}>
              {(close) => editor(key, close)}
            </Dropdown>
            {text && (
              <button
                type="button"
                aria-label={`Clear ${label.toLowerCase()} filter`}
                onClick={() => onChange(without(filters, clears))}
                className="grid size-7 place-items-center rounded-full hover:bg-surface"
              >
                ×
              </button>
            )}
          </span>
        )
      })}
      {anySet && (
        <button type="button" onClick={() => onChange({})} className="px-2 py-1 text-label font-medium text-fg-muted hover:text-fg">
          Clear all
        </button>
      )}
    </div>
  )
}
