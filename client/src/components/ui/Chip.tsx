import type { ReactNode } from 'react'

// A removable pill: settings categories, ticket tags.
export function Chip({ label, onRemove, disabled, children }: { label: string; onRemove: () => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <li className="flex h-8 items-center gap-1 rounded-full bg-neutral-bg pr-1 pl-3 text-label text-neutral-fg">
      {label}
      {children}
      <button
        type="button"
        aria-label={`Remove ${label}`}
        disabled={disabled}
        onClick={onRemove}
        className="grid size-6 place-items-center rounded-full hover:bg-border disabled:opacity-60"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </li>
  )
}
