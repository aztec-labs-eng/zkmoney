import { useState } from "react"
import { isDust, useStore } from "@obsidion/front-core"
import { useSession } from "../../platform/session"
import { usdAtomicFloor } from "../../ui/format"
import { useHideBalances } from "../../ui/prefs"
import { previousAccountCheckCopy as copy } from "./backupPasskeyCopy"
import { getPreviousAccountWatcher } from "./previousAccountWatcher"

/** The Passkeys panel's row for the previous account: a check now, ahead of the daily one. */
export function PreviousAccountCheckRow() {
  const watcher = getPreviousAccountWatcher()
  const { address, amount, dust } = useStore(watcher.state)
  const session = useSession()
  const [hideBal] = useHideBalances()
  const [checking, setChecking] = useState(false)
  if (!address) return null
  const check = () => {
    setChecking(true)
    void session
      .checkPreviousAccount()
      .catch((err: unknown) => console.warn("[previousAccount] check failed", err))
      .finally(() => setChecking(false))
  }
  const note =
    amount === undefined || dust === undefined
      ? copy.unread
      : isDust(amount, dust)
      ? copy.empty
      : copy.held(hideBal ? "$••••••" : usdAtomicFloor(amount))
  return (
    <section className="ww-contacts__section" data-testid="previous-account-check">
      <span className="ww-contacts__label">{copy.label}</span>
      <p className="ww-sheet__note" aria-live="polite">
        {note}{" "}
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={check}
          disabled={checking}
          data-testid="previous-account-check-now"
        >
          {checking ? copy.checking : copy.action}
        </button>
      </p>
    </section>
  )
}
