import { useId, type ComponentProps } from 'react'
import { cn } from '../../lib/cn'

type Props = ComponentProps<'textarea'> & {
  label: string
  error?: string
}

export function Textarea({ label, error, id, className, ...props }: Props) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const noteId = `${inputId}-note`

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-label font-medium">
        {label}
      </label>
      <textarea
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? noteId : undefined}
        className={cn(
          'resize-y rounded-md border bg-surface px-3 py-2 text-base text-fg',
          error ? 'border-danger' : 'border-border-input',
          className,
        )}
        {...props}
      />
      {error && (
        <p id={noteId} className="text-xs text-danger-fg">
          {error}
        </p>
      )}
    </div>
  )
}
