import { useId } from 'react'
import { FilePicker } from '../components/FilePicker'
import { PageHeader } from '../components/PageHeader'
import { Button, LinkButton } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { Input } from '../components/ui/Input'
import { Select } from '../components/ui/Select'
import { Textarea } from '../components/ui/Textarea'
import { useSession } from '../features/auth/session'
import { PRIORITIES } from '../features/tickets/tickets'
import { useNewTicket } from '../features/tickets/useTickets'
import { capitalize } from '../lib/format'

export function NewTicket() {
  const { categories } = useSession().session!.org
  const [state, action, pending] = useNewTicket()
  const { values, fieldErrors } = state
  const categoryNote = useId()

  return (
    <main className="mx-auto flex w-full max-w-160 flex-col gap-6 px-4 py-8">
      <PageHeader title="New ticket" description="Tell us what's going on. We'll reply here." />

      <form action={action} className="flex flex-col gap-5 rounded-lg bg-surface p-6">
        <FormError message={state.formError} />
        <Input
          label="Subject"
          name="subject"
          required
          maxLength={200}
          defaultValue={values.subject}
          error={fieldErrors.subject}
        />

        <label className="flex flex-col gap-1 text-label font-medium">
          Category
          <Select
            name="category"
            required
            defaultValue={values.category ?? categories[0]}
            aria-invalid={fieldErrors.category ? true : undefined}
            aria-describedby={fieldErrors.category ? categoryNote : undefined}
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {capitalize(c)}
              </option>
            ))}
          </Select>
          {fieldErrors.category && (
            <span id={categoryNote} className="text-xs font-normal text-danger-fg">
              {fieldErrors.category}
            </span>
          )}
        </label>

        <fieldset className="flex flex-col gap-1">
          <legend className="pb-1 text-label font-medium">How urgent is it?</legend>
          <div className="grid grid-cols-4 overflow-hidden rounded-md border border-border-input">
            {PRIORITIES.map((p) => (
              <label
                key={p.value}
                className="flex h-11 cursor-pointer items-center justify-center border-r border-border-strong text-sm font-medium text-fg-muted last:border-r-0 has-[:checked]:bg-primary-soft has-[:checked]:text-primary-hover has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-primary"
              >
                <input
                  type="radio"
                  name="priority"
                  value={p.value}
                  defaultChecked={p.value === (values.priority ?? 'medium')}
                  className="sr-only"
                />
                {p.label}
              </label>
            ))}
          </div>
          <span className="text-xs text-fg-subtle">Urgent = you can't work at all. We see it first.</span>
        </fieldset>

        <Textarea
          label="Description"
          name="description"
          required
          rows={5}
          maxLength={10_000}
          defaultValue={values.description}
          error={fieldErrors.description}
        />

        <FilePicker variant="dropzone" />

        <div className="flex justify-end gap-2">
          <LinkButton to="/portal" variant="ghost">
            Cancel
          </LinkButton>
          <Button type="submit" disabled={pending}>
            {pending ? 'Submitting…' : 'Submit ticket'}
          </Button>
        </div>
      </form>
    </main>
  )
}
