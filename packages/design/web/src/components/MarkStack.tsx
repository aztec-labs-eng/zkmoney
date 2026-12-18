import type { ReactNode } from "react"
import { Icon } from "./Icon"

/** One mark of a `MarkStack`: what is held, solid, or what is coming, dashed. */
export interface StackMark {
  /** A held mark's own art, such as a coin's logo; unset for a coming mark. */
  art?: ReactNode
  /** A coming mark's glyph. */
  icon?: string
}

/** The most marks a stack shows; the last is the "more" plus. */
const MAX_MARKS = 4

/**
 * Overlapping 64px marks, each 50px right of the last and under it: the held ones solid, then the
 * coming ones, dashed, then a plus for more. Never more than four.
 */
export function MarkStack({ marks, label }: { marks: readonly StackMark[]; label: string }) {
  const shown = [...marks.slice(0, MAX_MARKS - 1), { icon: "plus" }]
  return (
    <span className="zkm-mark-stack" role="img" aria-label={label}>
      {shown.map((mark, index) =>
        mark.art ? (
          <span
            key={index}
            className="zkm-mark-stack__mark zkm-mark-stack__mark--held"
            style={{ zIndex: shown.length - index }}
          >
            {mark.art}
          </span>
        ) : (
          <span
            key={index}
            className="zkm-mark-stack__mark"
            style={{ zIndex: shown.length - index }}
          >
            <span className="zkm-mark-stack__disc">
              <Icon name={mark.icon ?? "plus"} size={24} />
            </span>
          </span>
        ),
      )}
    </span>
  )
}
