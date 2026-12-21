import { useEffect, useId, useRef, useState, type DragEvent } from 'react'
import { FILE_ACCEPT, fileProblem } from '../features/tickets/tickets'
import { cn } from '../lib/cn'
import { fileSize } from '../lib/format'

interface Props {
  // dropzone: the New ticket form. button: "Attach file" in a reply box.
  variant: 'dropzone' | 'button'
}

// A native <input type="file" name="files">, so the files travel in the form's
// FormData. The chosen list lives in the input; this state only mirrors it for
// the chips. ponytail: the form resets after every submit (React), so files must
// be chosen again after a failed send.
export function FilePicker({ variant }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [problem, setProblem] = useState<string>()
  const inputId = useId()
  const noteId = useId()

  useEffect(() => {
    const form = input.current?.form
    const clear = () => {
      setFiles([])
      setProblem(undefined)
    }
    form?.addEventListener('reset', clear)
    return () => form?.removeEventListener('reset', clear)
  }, [])

  // Puts `next` into the input, unless it breaks the rules (then keeps the old list).
  const choose = (next: File[]) => {
    const why = fileProblem(next)
    setProblem(why)
    const list = new DataTransfer()
    for (const f of why ? files : next) list.items.add(f)
    input.current!.files = list.files
    if (!why) setFiles(next)
  }

  const drop = (e: DragEvent) => {
    e.preventDefault()
    choose([...files, ...e.dataTransfer.files])
  }

  return (
    <div className={cn('flex flex-col gap-1', variant === 'dropzone' && 'text-label font-medium')}>
      {variant === 'dropzone' && <span>Attachments</span>}
      <input
        ref={input}
        id={inputId}
        type="file"
        name="files"
        multiple
        accept={FILE_ACCEPT}
        aria-describedby={noteId}
        onChange={(e) => choose([...files, ...e.target.files!])}
        className="sr-only"
      />
      {variant === 'dropzone' ? (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={drop}
          className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong p-5 text-center"
        >
          <label htmlFor={inputId} className="cursor-pointer text-sm font-medium text-primary hover:text-primary-hover">
            Choose files
          </label>
          <span id={noteId} className="text-xs font-normal text-fg-subtle">
            or drop them here · PNG, JPG, PDF, TXT · up to 10 MB each
          </span>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          onDragOver={(e) => e.preventDefault()}
          onDrop={drop}
          className="inline-flex h-10 cursor-pointer items-center self-start rounded-md px-3 text-sm font-medium text-fg-muted hover:bg-canvas hover:text-fg"
        >
          Attach file
          <span id={noteId} className="sr-only">
            PNG, JPG, PDF or TXT, up to 10 MB each
          </span>
        </label>
      )}
      {problem && (
        <span role="alert" className="text-xs font-normal text-danger-fg">
          {problem}
        </span>
      )}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1 pt-1 text-label font-normal text-fg-muted">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-1">
              {f.name} · {fileSize(f.size)}
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                onClick={() => choose(files.filter((_, j) => j !== i))}
                className="grid size-10 place-items-center rounded-full text-fg-subtle hover:bg-canvas hover:text-fg"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
