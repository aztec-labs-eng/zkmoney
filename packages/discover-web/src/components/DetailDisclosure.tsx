import { useEffect, useId, useState } from "react"
import type { TechnicalNote } from "../content/types"
import { useCurrentChapter } from "../engine/context"

/** Progressive-disclosure technical layer. Transient interaction state is
 * reconciled with scroll position: leaving the chapter closes the panel so
 * revisiting from either direction starts from the same state. */
export function DetailDisclosure({ detail, chapter }: { detail: TechnicalNote; chapter: number }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const current = useCurrentChapter()

  useEffect(() => {
    if (current !== chapter) setOpen(false)
  }, [current, chapter])

  return (
    <div className="dw-detail">
      <button
        type="button"
        className="dw-detail-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        For the curious
      </button>
      {open && (
        <div className="dw-detail-body" id={id}>
          <h3>{detail.title}</h3>
          {detail.body.map((b, i) => (
            <p key={i}>{b}</p>
          ))}
        </div>
      )}
    </div>
  )
}
