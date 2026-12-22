import type { CSSProperties, ReactNode } from "react"

export interface CardProps {
  children: ReactNode
  radius?: number
  padding?: number | string
  className?: string
  style?: CSSProperties
}

export function Card({ children, radius = 12, padding = 12, className, style }: CardProps) {
  return (
    <div
      className={["zkm-card", className].filter(Boolean).join(" ")}
      style={{ borderRadius: radius, padding, ...style }}
    >
      {children}
    </div>
  )
}
