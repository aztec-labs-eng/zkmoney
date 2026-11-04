import { useEffect, useRef } from "react"
import { useResource, useStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { useHideBalances } from "../../../ui/prefs"
import { panelCopy } from "../backupPasskeyCopy"
import { useBackupRotations } from "../backupRotationStore"
import { heldHoldings, previousAccountView, type PreviousAccountView } from "../previousAccountView"
import { getPreviousAccountWatcher, type PreviousHolding } from "../previousAccountWatcher"
import copy from "./PreviousAccountCheckRow.copy"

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
  const leave = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    leave.current = controller
    return () => controller.abort()
  }, [])
  if (!state.address && !saved) return null

  const view = previousAccountView(state, rotations)
  const amount = (atomic: bigint) => (hideBal ? HIDDEN_BALANCE : usdAtomicFloor(atomic))
  const { line, detail, action } = rowCopy(view, heldText(heldHoldings(state.holdings), amount))
  // A check's or a move's failure is its outcome, published in the watcher's state.
  const check = () => {
    if (wallet) void watcher.check(wallet)
  }
  const move = () => void watcher.move({ signal: leave.current?.signal })
  return (
    <section className="ww-contacts__section" data-testid="previous-account">
      <span className="ww-contacts__label">{copy.label}</span>
      <p className="ww-sheet__note" aria-live="polite">
        {detail ? fmt(copy.withDetail, { line, detail }) : line}{" "}
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={check}
          disabled={state.checking || state.moving || !wallet}
          data-testid="previous-account-check"
        >
          {state.checking ? copy.checking : copy.check}
        </button>
        {action && !state.checking && (
          <>
            {copy.separator}
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={move}
              data-testid="previous-account-move"
            >
              {action === "retry" ? panelCopy.tryAgain : copy.move}
            </button>
          </>
        )}
      </p>
    </section>
  )
}

/** What a check found, as the row shows it: Main's amount, then Savings' value. */
function heldText(holdings: readonly PreviousHolding[], amount: (atomic: bigint) => string) {
  const parts = holdings.map((holding) => {
    if (holding.kind === "main") return amount(holding.amount)
    return holding.value === undefined
      ? copy.savingsUnpriced
      : fmt(copy.inSavings, { amount: amount(holding.value) })
  })
  return parts.length === 0
    ? ""
    : parts.reduce((first, second) => fmt(copy.both, { first, second }))
}

/** What the row says, `held` being what a check found as shown, and its action. */
function rowCopy(
  view: PreviousAccountView,
  held: string,
): { line: string; detail?: string; action?: "move" | "retry" } {
  const found = fmt(copy.found, { held })
  switch (view) {
    case "unread":
    case "empty":
    case "incomplete":
    case "moving":
      return { line: copy.line[view] }
    case "backupUnclaimed":
      return { line: copy.line.backupUnclaimed, detail: copy.detail.backupUnclaimed }
    case "move":
      return { line: found, action: "move" }
    case "rotationsUnread":
      return { line: found }
    case "resume":
    case "backupSession":
    case "stuck":
      return { line: found, detail: copy.detail[view] }
    case "refused":
    case "failed":
      return { line: found, detail: copy.detail[view], action: "retry" }
  }
}
