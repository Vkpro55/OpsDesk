import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      className={cn(
        'h-10 rounded-md border border-border-input bg-surface px-2 text-base text-fg disabled:border-border disabled:bg-neutral-bg disabled:text-fg-muted',
        className,
      )}
      {...props}
    />
  )
}
