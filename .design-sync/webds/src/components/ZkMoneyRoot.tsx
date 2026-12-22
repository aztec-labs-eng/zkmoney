import type { CSSProperties, ReactNode } from "react"

export interface ZkMoneyRootProps {
  children?: ReactNode
  flush?: boolean
  className?: string
  style?: CSSProperties
}

export function ZkMoneyRoot({ children, flush = false, className, style }: ZkMoneyRootProps) {
  return (
    <div
      className={["zkm-root", className].filter(Boolean).join(" ")}
      style={{ padding: flush ? 0 : 16, ...style }}
    >
      {children}
    </div>
  )
}
