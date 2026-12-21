import { useEffect, useId, useRef, type ReactNode } from 'react'

interface Props {
  label: string
  button: ReactNode
  buttonClassName?: string
  // Gets close(), for forms that apply and dismiss.
  children: (close: () => void) => ReactNode
}

// A button that opens a native popover just below it: the browser handles
// Escape, clicking outside and the top layer.
export function Dropdown({ label, button, buttonClassName, children }: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const p = panel.current!
    const place = (e: Event) => {
      if ((e as ToggleEvent).newState !== 'open') return
      const r = trigger.current!.getBoundingClientRect()
      p.style.top = `${r.bottom + 4}px`
      p.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 296))}px`
    }
    p.addEventListener('beforetoggle', place)
    return () => p.removeEventListener('beforetoggle', place)
  }, [])

  return (
    <>
      <button ref={trigger} type="button" popoverTarget={id} className={buttonClassName}>
        {button}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="fixed inset-auto m-0 w-72 rounded-lg border border-border bg-surface p-4 text-fg shadow-popover"
      >
        {children(() => document.getElementById(id)?.hidePopover())}
      </div>
    </>
  )
}
