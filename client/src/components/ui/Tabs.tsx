import { cn } from '../../lib/cn'

interface Props<T extends string> {
  label: string
  tabs: { id: T; label: string; count?: number }[]
  active: T
  onChange: (id: T) => void
}

export function Tabs<T extends string>({ label, tabs, active, onChange }: Props<T>) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 border-b border-border">
      {tabs.map((tab) => {
        const selected = tab.id === active
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(tab.id)}
            className={cn(
              '-mb-px flex h-10 items-center gap-2 border-b-2 px-3 text-sm',
              selected ? 'border-primary font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
            )}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span
                className={cn(
                  'rounded-full px-2 text-xs',
                  selected ? 'bg-progress-bg text-progress-fg' : 'bg-neutral-bg text-neutral-fg',
                )}
              >
                {tab.count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
