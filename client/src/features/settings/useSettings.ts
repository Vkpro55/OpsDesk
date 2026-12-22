import { useActionState, useEffect, useState } from 'react'
import { get, patch } from '../../lib/api'
import { toFormErrors } from '../../lib/formErrors'
import { readDraft, toDraft, toPatch, type OrgSettings, type SettingsDraft } from './settings'

type LoadState = { status: 'loading' } | { status: 'ready'; settings: OrgSettings } | { status: 'error' }

export function useSettings() {
  const [state, setState] = useState<LoadState>({ status: 'loading' })

  useEffect(() => {
    get<OrgSettings>('/org/settings').then(
      (settings) => setState({ status: 'ready', settings }),
      () => setState({ status: 'error' }),
    )
  }, [])

  return { state, setSettings: (settings: OrgSettings) => setState({ status: 'ready', settings }) }
}

export interface SaveState {
  draft: SettingsDraft
  fieldErrors: Record<string, string>
  formError?: string
  saved?: boolean
}

// React resets the form: echo draft as defaults.
export function useSaveSettings(settings: OrgSettings, isOwner: boolean, onSaved: (saved: OrgSettings) => void) {
  return useActionState(
    async (_prev: SaveState, form: FormData): Promise<SaveState> => {
      // A disabled timezone isn't submitted.
      const draft = { ...readDraft(form), ...(!isOwner && { name: settings.name, timezone: settings.timezone }) }
      const { patch: body, fieldErrors } = toPatch(draft, isOwner)
      if (!body) return { draft, fieldErrors }

      try {
        const saved = await patch<OrgSettings>('/org/settings', body)
        onSaved(saved)
        return { draft: toDraft(saved), fieldErrors: {}, saved: true }
      } catch (err) {
        const errors = toFormErrors(err)
        return { draft, fieldErrors: {}, formError: errors.formError ?? Object.values(errors.fieldErrors)[0] }
      }
    },
    { draft: toDraft(settings), fieldErrors: {} },
  )
}
