import type { ReactNode } from 'react'
import { cn } from '../lib/cn'

// A stat card: label, big value, small note (SLA and Analytics screens).
export function Stat({ label, value, note, tone, title }: { label: string; value: string; note: string; tone?: string; title?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-surface p-4 shadow-card" title={title}>
      <span className="text-xs text-fg-muted">{label}</span>
      <span className={cn('text-3xl font-semibold', tone)}>{value}</span>
      <span className="text-xs text-fg-subtle">{note}</span>
    </div>
  )
}

// A titled white card.
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-lg bg-surface p-5 shadow-card">
      <h2 className="text-[15px] leading-[22px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}
