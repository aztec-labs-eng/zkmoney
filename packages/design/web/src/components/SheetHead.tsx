import type { CSSProperties, ReactNode } from "react"

export interface SheetHeadProps {
  /** The sheet's title. A long one wraps under its first line. */
  title?: ReactNode
  /** The control at the start, such as a back button. */
  back?: ReactNode
  /** The control at the end, such as a close button. */
  close?: ReactNode
  /** Beside the title on a start-aligned head, such as a pill. */
  aside?: ReactNode
  /** `center` keeps the title centered between the two controls; `start` puts it after the first. */
  align?: "center" | "start"
  /** The controls' height in px. Default 40. */
  controlSize?: number
  /** The title's line height in px. Default 28. */
  lineHeight?: number
  /** The title's id, for the sheet's `aria-labelledby`. */
  titleId?: string
  className?: string
}

/**
 * A sheet's top row: a control at each end and the title between them, the title's first line
 * centered on the controls however many lines it takes.
 */
export function SheetHead({
  title,
  back,
  close,
  aside,
  align = "center",
  controlSize = 40,
  lineHeight = 28,
  titleId,
  className,
}: SheetHeadProps) {
  const vars = {
    "--zkm-sheet-head-control": `${controlSize}px`,
    "--zkm-sheet-head-line": `${lineHeight}px`,
  } as CSSProperties
  const heading = title !== undefined && (
    <h2 className="zkm-sheet-head__title" id={titleId}>
      {title}
    </h2>
  )
  return (
    <div
      className={["zkm-sheet-head", align === "start" && "zkm-sheet-head--start", className]
        .filter(Boolean)
        .join(" ")}
      style={vars}
    >
      <span className="zkm-sheet-head__slot">{back}</span>
      {aside ? (
        <span className="zkm-sheet-head__main">
          {heading}
          <span className="zkm-sheet-head__aside">{aside}</span>
        </span>
      ) : (
        heading || <span />
      )}
      <span className="zkm-sheet-head__slot zkm-sheet-head__slot--end">{close}</span>
    </div>
  )
}
