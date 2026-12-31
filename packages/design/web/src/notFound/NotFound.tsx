import type { ReactNode } from "react"
import copy from "./notFound.copy"

/**
 * The 404 that the marketing site and the wallet share. Each passes its own way home as `action`,
 * and loads `notFound.css` beside this file.
 */
export function NotFound({ action }: { action: ReactNode }) {
  return (
    <div className="zkm-not-found">
      <p className="zkm-not-found__code" aria-hidden="true">
        {copy.code}
      </p>
      <h1 className="zkm-not-found__title">{copy.heading}</h1>
      <p className="zkm-not-found__lede">{copy.lede}</p>
      <div className="zkm-not-found__action">{action}</div>
    </div>
  )
}
