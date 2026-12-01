import { formatDuration, parseDuration } from '../../lib/duration'

export const WEEKDAYS = [
  ['mon', 'Monday'],
  ['tue', 'Tuesday'],
  ['wed', 'Wednesday'],
  ['thu', 'Thursday'],
  ['fri', 'Friday'],
  ['sat', 'Saturday'],
  ['sun', 'Sunday'],
] as const
export type Weekday = (typeof WEEKDAYS)[number][0]

export const PRIORITIES = [
  ['urgent', 'P1 · Urgent'],
  ['high', 'P2 · High'],
  ['medium', 'P3 · Normal'],
  ['low', 'P4 · Low'],
] as const
export type Priority = (typeof PRIORITIES)[number][0]

export const AUTO_ASSIGN_MODES = [
  ['off', 'Manual', 'tickets stay unassigned'],
  ['round_robin', 'Round-robin', 'online agents take turns'],
  ['least_loaded', 'Least-loaded', 'online agent with fewest open tickets'],
] as const
export type AutoAssignMode = (typeof AUTO_ASSIGN_MODES)[number][0]

export type DayHours = { open: string; close: string } | null
export type BusinessHours = Record<Weekday, DayHours>

export interface OrgSettings {
  name: string
  timezone: string
  businessHours: BusinessHours
  slaPolicies: { priority: Priority; firstResponseMins: number; resolutionMins: number }[]
  categories: string[]
  autoAssignMode: AutoAssignMode
}

// What the form shows: like OrgSettings, but SLA targets as the text people type ("1d").
export interface SettingsDraft extends Omit<OrgSettings, 'slaPolicies'> {
  sla: Record<Priority, { firstResponse: string; resolution: string }>
}

const toMins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

// ADR-018: one business day = the org's longest open day.
export const dayMinutes = (hours: BusinessHours) =>
  Math.max(0, ...Object.values(hours).map((h) => (h ? toMins(h.close) - toMins(h.open) : 0))) || 540

export function toDraft(settings: OrgSettings): SettingsDraft {
  const { slaPolicies, ...rest } = settings
  const day = dayMinutes(settings.businessHours)
  const sla = Object.fromEntries(
    slaPolicies.map((p) => [
      p.priority,
      { firstResponse: formatDuration(p.firstResponseMins, day), resolution: formatDuration(p.resolutionMins, day) },
    ]),
  ) as SettingsDraft['sla']
  return { ...rest, sla }
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '')

export function readDraft(form: FormData): SettingsDraft {
  return {
    name: text(form, 'name'),
    timezone: text(form, 'timezone'),
    businessHours: Object.fromEntries(
      WEEKDAYS.map(([day]) => [
        day,
        form.get(`${day}.isOpen`) ? { open: text(form, `${day}.open`), close: text(form, `${day}.close`) } : null,
      ]),
    ) as BusinessHours,
    sla: Object.fromEntries(
      PRIORITIES.map(([p]) => [
        p,
        { firstResponse: text(form, `${p}.firstResponse`), resolution: text(form, `${p}.resolution`) },
      ]),
    ) as SettingsDraft['sla'],
    categories: form.getAll('categories').map(String),
    autoAssignMode: text(form, 'autoAssignMode') as AutoAssignMode,
  }
}

export type SettingsPatch = Partial<OrgSettings>

// Client-side checks for instant feedback; the server validates everything again.
export function toPatch(
  draft: SettingsDraft,
  isOwner: boolean,
): { patch?: SettingsPatch; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {}

  for (const [day] of WEEKDAYS) {
    const h = draft.businessHours[day]
    if (h && !(h.open && h.close && h.close > h.open))
      fieldErrors[`hours.${day}`] = 'Closing time must be after opening time.'
  }

  const day = dayMinutes(draft.businessHours)
  const slaPolicies = PRIORITIES.map(([priority]) => {
    const { firstResponse, resolution } = draft.sla[priority]
    const firstResponseMins = parseDuration(firstResponse, day)
    const resolutionMins = parseDuration(resolution, day)
    const invalid = 'Use d, h or m, like 4h or 1d 2h.'
    if (!firstResponseMins) fieldErrors[`${priority}.firstResponse`] = invalid
    if (!resolutionMins) fieldErrors[`${priority}.resolution`] = invalid
    else if (firstResponseMins && resolutionMins < firstResponseMins)
      fieldErrors[`${priority}.resolution`] = 'Must be at least the first response.'
    return { priority, firstResponseMins: firstResponseMins ?? 0, resolutionMins: resolutionMins ?? 0 }
  })

  if (Object.keys(fieldErrors).length) return { fieldErrors }

  const { name, timezone, businessHours, categories, autoAssignMode } = draft
  return {
    fieldErrors,
    patch: { ...(isOwner && { name, timezone }), businessHours, slaPolicies, categories, autoAssignMode },
  }
}
