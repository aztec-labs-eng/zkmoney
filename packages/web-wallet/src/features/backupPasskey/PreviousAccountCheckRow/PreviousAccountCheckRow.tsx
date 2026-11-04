import { useEffect, useRef, useState } from "react"
import { useResource, useStore } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { usdAtomicFloor } from "../../../ui/format"
import { useHideBalances } from "../../../ui/prefs"
import { previousAccountCopy as copy, previousAccountLine } from "../backupPasskeyCopy"
import { useBackupRotations } from "../backupRotationStore"
import { heldAmounts, previousAccountView } from "../previousAccountView"
import { getPreviousAccountWatcher } from "../previousAccountWatcher"

const HIDDEN = "$••••••"

/**
 * The Passkeys panel's row for funds that reached the account the wallet ran on before its backup
 * passkey: a check when the user asks, and a move of what it finds. Closing the panel stops a move
 * before its next prompt.
 */
export function PreviousAccountCheckRow() {
  const watcher = getPreviousAccountWatcher()
  const state = useStore(watcher.state)
  const session = useSession()
  const saved = useStore(session.savedPreviousAccount.address)
  const wallet = useResource(session.wallet)
  const rotations = useBackupRotations()
  const [hideBal] = useHideBalances()
  const [checking, setChecking] = useState(false)
  const leave = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    leave.current = controller
    return () => controller.abort()
  }, [])
  if (!state.address && !saved) return null

  const view = previousAccountView(state, rotations)
  const shown = heldAmounts(state.holdings ?? [], (atomic) =>
    hideBal ? HIDDEN : usdAtomicFloor(atomic),
  )
  const { line, detail, action } = previousAccountLine(view, shown)
  const check = () => {
    if (!wallet) return
    setChecking(true)
    void watcher
      .check(wallet)
      .catch((err: unknown) => console.warn("[previousAccount] check failed", err))
      .finally(() => setChecking(false))
  }
  // A move's failure is its outcome, published in the watcher's state.
  const move = () => void watcher.move({ signal: leave.current?.signal })
  return (
    <section className="ww-contacts__section" data-testid="previous-account">
      <span className="ww-contacts__label">{copy.label}</span>
      <p className="ww-sheet__note" aria-live="polite">
        {line}
        {detail && ` ${detail}`}{" "}
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={check}
          disabled={checking || state.moving || !wallet}
          data-testid="previous-account-check"
        >
          {checking ? copy.checking : copy.check}
        </button>
        {action && !checking && (
          <>
            {" · "}
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={move}
              data-testid="previous-account-move"
            >
              {copy[action]}
            </button>
          </>
        )}
      </p>
    </section>
  )
}
