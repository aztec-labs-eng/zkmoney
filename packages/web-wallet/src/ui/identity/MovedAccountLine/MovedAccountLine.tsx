import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import {
  clearMovedAccountMark,
  movedAccountMark,
} from "@obsidion/wallet-features/flows/identity/movedAccount"
import copy from "@obsidion/wallet-features/identity/MovedAccountLine/MovedAccountLine.copy"
import styles from "./MovedAccountLine.module.css"

/**
 * Home's one-time line after the page reloaded into the account a backup add on another device
 * moved the wallet to. The mark is read and cleared as the line mounts, so it shows on this load
 * alone.
 */
export function MovedAccountLine() {
  const session = useSession()
  const [mark] = useState(() => {
    const mark = movedAccountMark(session.page.platform.storage)
    clearMovedAccountMark(session.page.platform.storage)
    return mark
  })
  const [dismissed, setDismissed] = useState(false)
  const identity = useStore(session.identity).value
  const show =
    !dismissed &&
    mark !== undefined &&
    identity !== null &&
    identity.address.toLowerCase() === mark.toLowerCase()
  if (!show) return null
  return (
    <div className={`ww-banner ${styles.line}`} data-testid="moved-account-line" aria-live="polite">
      <span className="ww-banner__text">
        <span className="ww-banner__body">{copy.body}</span>
      </span>
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        onClick={() => setDismissed(true)}
        data-testid="moved-account-dismiss"
      >
        {copy.ok}
      </button>
    </div>
  )
}
