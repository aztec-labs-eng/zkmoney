import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface StackMark {
  art?: ReactNode
  icon?: string
}

const MAX_MARKS = 4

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
