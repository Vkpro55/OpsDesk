import { useRef, useState, type ReactNode } from 'react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { FormError } from '../components/ui/FormError'
import { Input } from '../components/ui/Input'
import { Select } from '../components/ui/Select'
import { useSession } from '../features/auth/session'
import {
  AUTO_ASSIGN_MODES,
  dayMinutes,
  PRIORITIES,
  WEEKDAYS,
  type DayHours,
  type OrgSettings,
} from '../features/settings/settings'
import { useSaveSettings, useSettings } from '../features/settings/useSettings'

const TIME_ZONES = Intl.supportedValuesOf('timeZone')

export function Settings() {
  const { state, setSettings } = useSettings()
  const [version, setVersion] = useState(0)

  if (state.status === 'loading') return <PageHeader title="Settings" />
  if (state.status === 'error')
    return (
      <>
        <PageHeader title="Settings" />
        <FormError message="We couldn't load settings. Refresh the page to try again." />
      </>
    )

  // Discard = remount the form from the last loaded settings.
  return (
    <SettingsForm
      key={version}
      settings={state.settings}
      onSaved={setSettings}
      onDiscard={() => setVersion((v) => v + 1)}
    />
  )
}

interface FormProps {
  settings: OrgSettings
  onSaved: (saved: OrgSettings) => void
  onDiscard: () => void
}

function SettingsForm({ settings, onSaved, onDiscard }: FormProps) {
  const { session, setSession } = useSession()
  const isOwner = session!.role === 'owner'
  const [state, action, pending] = useSaveSettings(settings, isOwner, (saved) => {
    onSaved(saved)
    setSession({ ...session!, org: { ...session!.org, name: saved.name } })
  })
  const { draft, fieldErrors } = state
  const zones = [...new Set([draft.timezone, 'UTC', ...TIME_ZONES])]

  return (
    <form action={action} className="flex flex-col gap-6">
      <PageHeader
        title="Settings"
        actions={
          <>
            {state.saved && !pending && (
              <p role="status" className="text-sm text-ok-fg">
                Saved.
              </p>
            )}
            <Button variant="secondary" onClick={onDiscard} disabled={pending}>
              Discard
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save changes'}
            </Button>
          </>
        }
      />
      <FormError message={state.formError} />

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-6">
          <Section title="Organization">
            <Input label="Name" name="name" required minLength={2} maxLength={80} readOnly={!isOwner} defaultValue={draft.name} />
            <label className="flex flex-col gap-1 text-label font-medium">
              Timezone
              <Select name="timezone" defaultValue={draft.timezone} disabled={!isOwner}>
                {zones.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </Select>
              <span className="text-xs font-normal text-fg-subtle">Only the owner can change name and timezone.</span>
            </label>
          </Section>

          <Section title="Business hours">
            {WEEKDAYS.map(([day, label]) => (
              <DayRow
                key={day}
                day={day}
                label={label}
                hours={draft.businessHours[day]}
                error={fieldErrors[`hours.${day}`]}
              />
            ))}
            <Hint>
              SLA clocks only run in these hours. "1d" means one business day ({dayMinutes(settings.businessHours) / 60}{' '}
              h, your longest open day).
            </Hint>
          </Section>
        </div>

        <div className="flex flex-col gap-6">
          <Section title="SLA targets">
            <div className="grid grid-cols-[auto_1fr_1fr] items-start gap-x-3 gap-y-2 text-sm">
              <span className="text-xs text-fg-subtle">Priority</span>
              <span className="text-xs text-fg-subtle">First response</span>
              <span className="text-xs text-fg-subtle">Resolution</span>
              {PRIORITIES.map(([priority, label]) => (
                <SlaRow
                  key={priority}
                  priority={priority}
                  label={label}
                  values={draft.sla[priority]}
                  errors={fieldErrors}
                />
              ))}
            </div>
            <Hint>Changes apply to new tickets only.</Hint>
          </Section>

          <Section title="Ticket categories">
            <CategoryChips initial={draft.categories} />
          </Section>

          <Section title="Auto-assignment">
            {AUTO_ASSIGN_MODES.map(([mode, label, hint]) => (
              <label key={mode} className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="autoAssignMode"
                  value={mode}
                  defaultChecked={draft.autoAssignMode === mode}
                  className="size-4 accent-primary"
                />
                {label} — {hint}
              </label>
            ))}
          </Section>
        </div>
      </div>
    </form>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="flex flex-col gap-3 p-6">
      <h2 className="text-[15px] leading-[22px] font-semibold">{title}</h2>
      {children}
    </Card>
  )
}

const Hint = ({ children }: { children: ReactNode }) => <p className="text-xs text-fg-subtle">{children}</p>

const FieldNote = ({ id, error }: { id: string; error?: string }) =>
  error ? (
    <p id={id} className="text-xs text-danger-fg">
      {error}
    </p>
  ) : null

const smallInput =
  'h-10 rounded-md border border-border-input bg-surface px-2 text-base text-fg aria-invalid:border-danger'

function DayRow({ day, label, hours, error }: { day: string; label: string; hours: DayHours; error?: string }) {
  const [open, setOpen] = useState(hours !== null)
  const errorId = `hours-${day}-error`
  const invalid = error ? true : undefined

  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-10 flex-wrap items-center gap-3 text-sm">
        <label className="flex w-28 items-center gap-2">
          <input
            type="checkbox"
            name={`${day}.isOpen`}
            defaultChecked={open}
            onChange={(e) => setOpen(e.target.checked)}
            className="size-4 accent-primary"
          />
          {label}
        </label>
        {open ? (
          <>
            <input
              type="time"
              name={`${day}.open`}
              aria-label={`${label} opens`}
              defaultValue={hours?.open ?? '09:00'}
              aria-invalid={invalid}
              aria-describedby={error ? errorId : undefined}
              className={smallInput}
            />
            <span className="text-fg-subtle">to</span>
            <input
              type="time"
              name={`${day}.close`}
              aria-label={`${label} closes`}
              defaultValue={hours?.close ?? '18:00'}
              aria-invalid={invalid}
              aria-describedby={error ? errorId : undefined}
              className={smallInput}
            />
          </>
        ) : (
          <span className="text-fg-subtle">Closed</span>
        )}
      </div>
      <FieldNote id={errorId} error={error} />
    </div>
  )
}

interface SlaRowProps {
  priority: string
  label: string
  values: { firstResponse: string; resolution: string }
  errors: Record<string, string>
}

function SlaRow({ priority, label, values, errors }: SlaRowProps) {
  return (
    <>
      <span className="flex h-10 items-center font-medium">{label}</span>
      {(['firstResponse', 'resolution'] as const).map((field) => {
        const key = `${priority}.${field}`
        return (
          <div key={field} className="flex min-w-0 flex-col gap-1">
            <input
              name={key}
              aria-label={`${label} ${field === 'firstResponse' ? 'first response' : 'resolution'}`}
              defaultValue={values[field]}
              required
              aria-invalid={errors[key] ? true : undefined}
              aria-describedby={errors[key] ? `${key}-error` : undefined}
              className={`${smallInput} w-full`}
            />
            <FieldNote id={`${key}-error`} error={errors[key]} />
          </div>
        )
      })}
    </>
  )
}

function CategoryChips({ initial }: { initial: string[] }) {
  const [items, setItems] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)

  const add = () => {
    const value = inputRef.current!.value.trim()
    if (value && !items.some((c) => c.toLowerCase() === value.toLowerCase())) setItems([...items, value])
    inputRef.current!.value = ''
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-wrap gap-2">
        {items.map((c) => (
          <li key={c} className="flex h-8 items-center gap-1 rounded-full bg-neutral-bg pr-1 pl-3 text-label text-neutral-fg">
            {c}
            <input type="hidden" name="categories" value={c} />
            <button
              type="button"
              aria-label={`Remove ${c}`}
              onClick={() => setItems(items.filter((x) => x !== c))}
              className="grid size-6 place-items-center rounded-full hover:bg-border"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </li>
        ))}
        {items.length === 0 && <li className="text-sm text-fg-subtle">No categories yet.</li>}
      </ul>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          aria-label="New category"
          placeholder="New category"
          maxLength={40}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
          className={`${smallInput} min-w-0 flex-1`}
        />
        <Button variant="secondary" onClick={add}>
          Add
        </Button>
      </div>
    </div>
  )
}
