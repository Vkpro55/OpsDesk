import { useState, type ReactNode } from 'react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { FormError } from '../components/ui/FormError'
import { Tabs } from '../components/ui/Tabs'
import { backoffText, lastRunText, untilText, type JobsOverview, type QueueTab } from '../features/jobs/jobs'
import { useJobs } from '../features/jobs/useJobs'
import { cn } from '../lib/cn'
import { dateTime, timeAgo } from '../lib/format'

const cell = 'border-b border-border px-3 py-2.5 whitespace-nowrap'

function Table({ heads, children, className }: { heads: string[]; children: ReactNode; className?: string }) {
  return (
    <table className={cn('w-full border-collapse text-left text-label', className)}>
      <thead className="text-xs text-fg-subtle">
        <tr>
          {heads.map((h, i) => (
            <th key={i} className={cn(cell, 'font-medium')}>
              {h || <span className="sr-only">Actions</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="overflow-x-auto rounded-lg bg-surface px-2 py-4 shadow-card">
      <h2 className="mx-3 mb-2 text-[15px] leading-[22px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function HealthChip({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', ok ? 'bg-ok-bg text-ok-fg' : 'bg-bad-bg text-bad-fg')}>
      {children}
    </span>
  )
}

export function Jobs() {
  const { state, busy, actionError, act } = useJobs()
  const [tab, setTab] = useState<QueueTab>('retrying')

  if (state.status === 'loading') return <PageHeader title="Jobs" />
  if (state.status === 'error')
    return (
      <>
        <PageHeader title="Jobs" />
        <FormError message="We couldn't load the jobs. Refresh the page to try again." />
      </>
    )
  const d = state.data

  const totals: [string, number, string?][] = [
    ['Waiting', d.totals.waiting],
    ['Active', d.totals.active],
    ['Retrying', d.totals.retrying, 'text-warn-fg'],
    ['Dead-letter', d.totals.dead, 'text-bad-fg'],
    ['Completed 24h', d.totals.completed],
  ]

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Counts cover every queue. The lists below show your organization's jobs only."
        actions={
          <div className="flex flex-wrap gap-2">
            <HealthChip ok={d.health.mongo}>MongoDB {d.health.mongo ? 'up' : 'down'}</HealthChip>
            <HealthChip ok={d.health.redis}>Redis {d.health.redis ? 'up' : 'down'}</HealthChip>
            <HealthChip ok={d.health.workers > 0}>Workers {d.health.workers}</HealthChip>
          </div>
        }
      />

      {state.stale && <FormError message="We couldn't refresh the jobs. Showing the last data we loaded." />}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {totals.map(([label, value, tone]) => (
          <div key={label} className="flex flex-col gap-1 rounded-lg bg-surface p-4 shadow-card">
            <span className="text-xs text-fg-muted">{label}</span>
            <span className={cn('text-2xl font-semibold', tone)}>{value.toLocaleString('en')}</span>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Queues">
          <Table heads={['Queue', 'Waiting', 'Active', 'Retrying', 'Dead', 'Done 24h']}>
            {d.queues.map((q) => (
              <tr key={q.name}>
                <td className={cn(cell, 'font-medium')}>{q.name}</td>
                {[q.waiting, q.active, q.retrying, q.dead, q.completed].map((n, i) => (
                  <td key={i} className={cell}>
                    {n.toLocaleString('en')}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        </Section>
        <Section title="Scheduled">
          <Table heads={['Job', 'Runs', 'Last run', 'Next']}>
            {d.scheduled.map((s) => (
              <tr key={s.id}>
                <td className={cn(cell, 'font-medium')}>{s.id}</td>
                <td className={cn(cell, 'text-fg-muted')}>{s.every}</td>
                <td className={cn(cell, s.lastRun && !s.lastRun.ok && 'text-bad-fg')}>{lastRunText(s.lastRun)}</td>
                <td className={cn(cell, 'text-fg-muted')}>{s.nextRun ? dateTime(s.nextRun) : '—'}</td>
              </tr>
            ))}
          </Table>
        </Section>
      </div>

      <section className="flex flex-col gap-2 overflow-x-auto rounded-lg bg-surface px-2 py-4 shadow-card">
        <div className="mx-3">
          <Tabs
            label="Job lists"
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'retrying', label: 'Retrying', count: d.retrying.length },
              { id: 'deadLetter', label: 'Dead-letter', count: d.deadLetter.length },
              { id: 'completed', label: 'Completed' },
            ]}
          />
        </div>
        <div className="mx-3">
          <FormError message={actionError} />
        </div>
        <div role="tabpanel">
          <JobList tab={tab} data={d} busy={busy} act={act} />
        </div>
        <p className="mx-3 text-xs text-fg-subtle">{backoffText(d.backoff)}</p>
      </section>
    </>
  )
}

type Act = ReturnType<typeof useJobs>['act']

function JobName({ name, queue }: { name: string; queue: string }) {
  return (
    <>
      <div className="font-medium">{name}</div>
      <div className="text-xs text-fg-subtle">{queue}</div>
    </>
  )
}

function JobList({ tab, data, busy, act }: { tab: QueueTab; data: JobsOverview; busy: boolean; act: Act }) {
  const empty = (text: string) => <p className="mx-3 py-6 text-center text-sm text-fg-muted">{text}</p>

  if (tab === 'completed') {
    if (!data.completed.length) return empty('No completed jobs in the last 24 hours.')
    return (
      <Table heads={['Job', 'Attempts', 'Finished']} className="min-w-[560px]">
        {data.completed.map((j) => (
          <tr key={`${j.queue}/${j.id}`}>
            <td className={cell}>
              <JobName name={j.name} queue={j.queue} />
            </td>
            <td className={cell}>{j.attemptsMade || 1}</td>
            <td className={cell}>{timeAgo(j.finishedAt)}</td>
          </tr>
        ))}
      </Table>
    )
  }

  const rows =
    tab === 'retrying'
      ? data.retrying.map((j) => ({
          ...j,
          attempt: `${j.attemptsMade} of ${j.attempts}`,
          when: j.nextTryAt ? untilText(j.nextTryAt) : '—',
        }))
      : data.deadLetter.map((j) => ({ ...j, attempt: `${j.attemptsMade} tried`, when: timeAgo(j.failedAt) }))
  if (!rows.length) return empty(tab === 'retrying' ? 'No jobs are waiting to retry.' : 'No jobs in dead-letter.')

  return (
    <Table heads={['Job', 'Attempt', 'Last error', tab === 'retrying' ? 'Next try' : 'Failed', '']} className="min-w-[760px]">
      {rows.map((j) => (
        <tr key={`${j.queue}/${j.id}`}>
          <td className={cell}>
            <JobName name={j.name} queue={j.queue} />
          </td>
          <td className={cell}>{j.attempt}</td>
          <td className={cn(cell, 'whitespace-normal text-bad-fg')}>{j.error ?? '—'}</td>
          <td className={cell}>{j.when}</td>
          <td className={cn(cell, 'text-right')}>
            <Button variant="secondary" className="h-8 px-3 text-label" disabled={busy} onClick={() => act(tab, j, 'retry')}>
              Retry now
            </Button>{' '}
            <Button
              variant="danger"
              className="h-8 px-3 text-label"
              disabled={busy}
              onClick={() => confirm(`Discard ${j.name}? It won't run again.`) && act(tab, j, 'discard')}
            >
              Discard
            </Button>
          </td>
        </tr>
      ))}
    </Table>
  )
}
