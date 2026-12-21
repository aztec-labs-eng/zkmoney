import type { ReactNode } from "react"

/**
 * Two or three icon buttons in one glass pill, as the trust ring and the more button at the end of
 * a phone contact's header (Figma 2643:55394). Each button inside is a borderless 36px circle.
 */
export function ActionPill({ children }: { children: ReactNode }) {
  return <span className="zkm-action-pill">{children}</span>
}
