import { useState } from 'react'
import { downloadAttachment, type Attachment } from '../features/tickets/tickets'
import { fileSize } from '../lib/format'

// File chips under a message: "receipt.png · 182 KB". Only checked files download.
export function AttachmentList({ ticketId, attachments }: { ticketId: string; attachments: Attachment[] }) {
  const [failed, setFailed] = useState<string>()
  if (!attachments.length) return null

  return (
    <ul className="flex flex-col gap-1 pt-1 text-label">
      {attachments.map((a) => (
        <li key={a.id}>
          {a.status === 'ready' ? (
            <button
              type="button"
              onClick={() => downloadAttachment(ticketId, a).then(() => setFailed(undefined), () => setFailed(a.id))}
              className="text-left text-primary underline-offset-2 hover:text-primary-hover hover:underline"
            >
              {a.name} · {fileSize(a.size)}
            </button>
          ) : (
            <span className={a.status === 'rejected' ? 'text-danger-fg' : 'text-fg-subtle'}>
              {a.name} ·{' '}
              {a.status === 'rejected' ? "Rejected: the file isn't what its name says" : 'Checking the file…'}
            </span>
          )}
          {failed === a.id && (
            <span role="alert" className="ml-2 text-danger-fg">
              Couldn't download. Try again.
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
