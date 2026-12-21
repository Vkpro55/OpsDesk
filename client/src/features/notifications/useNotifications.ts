import { useCallback, useEffect, useState } from 'react'
import { useOnReconnect, useSocketEvent } from '../../hooks/useSocket'
import { get, post } from '../../lib/api'
import { addNotification, markRead, type AppNotification, type NotificationList } from './notifications'

// The signed-in user's bell: REST on load and after a reconnect, live events in
// between. Marking read updates the screen first; a failed request reloads the truth.
export function useNotifications() {
  const [list, setList] = useState<NotificationList>({ items: [], unreadCount: 0 })

  const load = useCallback(() => {
    get<NotificationList>('/notifications').then(setList, () => {})
  }, [])
  useEffect(load, [load])
  useOnReconnect(load)
  useSocketEvent<{ notification: AppNotification }>('notification:created', ({ notification }) =>
    setList((l) => addNotification(l, notification)),
  )

  const read = (id: string | 'all') => {
    setList((l) => markRead(l, id, new Date().toISOString()))
    post(id === 'all' ? '/notifications/read-all' : `/notifications/${id}/read`, {}).catch(load)
  }

  return { ...list, read }
}
