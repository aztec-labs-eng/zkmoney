import type { CSSProperties, ReactNode } from "react"

export interface SheetHeadProps {
  title?: ReactNode
  back?: ReactNode
  close?: ReactNode
  aside?: ReactNode
  align?: "center" | "start"
  controlSize?: number
  lineHeight?: number
  titleId?: string
  className?: string
}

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
