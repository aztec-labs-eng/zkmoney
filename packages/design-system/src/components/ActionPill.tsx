import type { ReactNode } from "react"

export function ActionPill({ children }: { children: ReactNode }) {
  return <span className="zkm-action-pill">{children}</span>
}
