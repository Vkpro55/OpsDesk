import type { ComponentProps } from 'react'
import { Link, type LinkProps } from 'react-router-dom'
import { cn } from '../../lib/cn'

const variants = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover hover:text-on-primary',
  secondary: 'border border-border-strong bg-surface text-fg hover:bg-canvas hover:text-fg',
  danger: 'text-danger-fg hover:bg-bad-bg',
  ghost: 'text-fg-muted hover:bg-canvas hover:text-fg',
}

type Variant = { variant?: keyof typeof variants }

const base =
  'inline-flex h-10 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60'

export function Button({ variant = 'primary', type = 'button', className, ...props }: ComponentProps<'button'> & Variant) {
  return <button type={type} className={cn(base, variants[variant], className)} {...props} />
}

// A link that looks like a button (navigation, not an action).
export function LinkButton({ variant = 'primary', className, ...props }: LinkProps & Variant) {
  return <Link className={cn(base, 'no-underline', variants[variant], className)} {...props} />
}
