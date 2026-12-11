import { useState } from "react"
import { leftBehind } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import {
  clearMovedAccountMark,
  movedAccountMark,
  sameAddress,
  selectMovedLine,
} from "@obsidion/wallet-features/flows/identity/movedAccount"
import copy from "@obsidion/wallet-features/identity/MovedAccountLine/MovedAccountLine.copy"
import styles from "./MovedAccountLine.module.css"

const NOTICE = { moved: copy.body, afterAll: copy.afterAll } as const

/**
 * Home's line after the page reloaded into the account a backup add moved the wallet to. The
 * one-time mark is read and cleared as the line mounts, so that notice shows on this load alone;
 * the line about money at the earlier address shows until a check finds none there, and `onMove`
 * opens Account history to move it.
 */
export function MovedAccountLine({ onMove }: { onMove: () => void }) {
  const session = useSession()
  const [once] = useState(() => {
    const mark = movedAccountMark(session.page.platform.storage)
    clearMovedAccountMark(session.page.platform.storage)
    return mark
  })
  const [dismissed, setDismissed] = useState(false)
  const address = useStore(session.identity).value?.address
  const mark = useStore(session.rotationMarks.view, (set) =>
    address ? leftBehind(set.records, address) : undefined,
  )
  const history = useStore(session.accountHistory)
  const line =
    dismissed || !address
      ? undefined
      : selectMovedLine(once !== undefined && sameAddress(once, address), mark, history)
  if (!line) return null
  return (
    <div className={`ww-banner ${styles.line}`} data-testid="moved-account-line" aria-live="polite">
      <span className="ww-banner__text">
        <span className="ww-banner__body">
          {[line.notice && NOTICE[line.notice], line.left && copy.left].filter(Boolean).join(" ")}
        </span>
      </span>
      {line.left && (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={onMove}
          data-testid="moved-account-move"
        >
          {copy.move}
        </button>
      )}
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
