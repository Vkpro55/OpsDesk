import { timeAgo } from '../../lib/format'

export type QueueTab = 'retrying' | 'deadLetter' | 'completed'

interface JobRow {
  id: string
  queue: string
  name: string
  attemptsMade: number
  error: string | null
}

export interface JobsOverview {
  health: { mongo: boolean; redis: boolean; workers: number }
  totals: { waiting: number; active: number; retrying: number; dead: number; completed: number }
  queues: { name: string; waiting: number; active: number; retrying: number; dead: number; completed: number }[]
  scheduled: { id: string; every: string; lastRun: { at: string; ok: boolean; ms: number } | null; nextRun: string | null }[]
  backoff: { attempts: number; delaysMs: number[] }
  retrying: (JobRow & { attempts: number; nextTryAt: string | null })[]
  deadLetter: (JobRow & { failedAt: string })[]
  completed: (JobRow & { attempts: number; finishedAt: string })[]
}

// "0.4s", "2s", "16s"
export const seconds = (ms: number) => (ms < 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`)

export const backoffText = ({ attempts, delaysMs }: JobsOverview['backoff']) =>
  `Exponential backoff: ${delaysMs.map(seconds).join(', ')}. After ${attempts} failed attempts a job moves to Dead-letter.`

// "in 16s", "in 3 min", "in 2 h", "now"
export function untilText(iso: string, now = Date.now()) {
  const s = Math.round((new Date(iso).getTime() - now) / 1000)
  if (s <= 0) return 'now'
  if (s < 60) return `in ${s}s`
  if (s < 3600) return `in ${Math.round(s / 60)} min`
  return `in ${Math.round(s / 3600)} h`
}

// "OK · 0.4s · 3 h ago", "Failed · 5 min ago", "Not run yet"
export const lastRunText = (run: JobsOverview['scheduled'][number]['lastRun'], now = Date.now()) =>
  run ? `${run.ok ? `OK · ${seconds(run.ms)}` : 'Failed'} · ${timeAgo(run.at, now)}` : 'Not run yet'
