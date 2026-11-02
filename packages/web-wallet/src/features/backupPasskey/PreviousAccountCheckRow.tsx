import { useEffect, useRef, useState } from "react"
import {
  isDust,
  memoryStore,
  useResource,
  useStore,
  type BackupRotationRecord,
} from "@obsidion/front-core"
import { useSession } from "../../platform/session"
import { usdAtomicFloor } from "../../ui/format"
import { useHideBalances } from "../../ui/prefs"
import {
  previousAccountCopy as copy,
  previousAccountLine,
  type PreviousAccountView,
} from "./backupPasskeyCopy"
import { useBackupRotations, type BackupRotations } from "./backupRotationStore"
import { previousAccountAddress } from "./previousAccountAddress"
import {
  getPreviousAccountWatcher,
  type PreviousAccountState,
  type PreviousHolding,
  type PreviousMoveOutcome,
} from "./previousAccountWatcher"

const HIDDEN = "$••••••"
const MAX_REFUSALS = 3

/** Spend refusals in a row this page session, and the cap the next move cuts its chunks to. */
const streak = memoryStore<{ refusals: number; cap?: bigint }>({ refusals: 0 })

function count(outcome: PreviousMoveOutcome): void {
  if (outcome.kind === "done") streak.set({ refusals: 0 })
  else if (outcome.kind === "refused" && outcome.reason === "spend") {
    streak.set({ refusals: streak.get().refusals + 1, cap: outcome.amount / 2n })
  }
}

/** A rotation that no longer moves its one-key account's balance. */
const finished = (record: BackupRotationRecord) =>
  record.phase === "done" ||
  record.phase === "conflict" ||
  record.phase === "recovered" ||
  (record.phase === "attention" &&
    (record.suspended === "done" || record.suspended === "recovered"))

const held = (holding: PreviousHolding) => !isDust(holding.amount, holding.dust)

export function previousAccountView(
  state: PreviousAccountState,
  rotations: BackupRotations,
  { refusals, cap }: { refusals: number; cap?: bigint },
): PreviousAccountView {
  if (state.moving) return "moving"
  const { holdings, address } = state
  if (!holdings || !address) return "unread"
  if (!holdings.some(held)) return "empty"
  if (!state.signs) return "backupSession"
  if (typeof rotations === "string") return "rotationsUnread"
  const owns = (record: BackupRotationRecord) =>
    record.rotation?.builtOver.l2Address.toLowerCase() === address.toLowerCase()
  // Two movers would ask for two prompts: an unfinished rotation keeps moving this balance itself.
  if (rotations.some((record) => owns(record) && !finished(record))) return "resume"
  if (refusals >= MAX_REFUSALS || (cap !== undefined && cap < 1n)) return "stuck"
  const last = state.lastResult
  if (last?.kind === "refused" && last.reason === "spend") return "refused"
  if (last?.kind === "refused" || last?.kind === "failed") return "failed"
  return "move"
}

/** What a check found, as the row shows it: Main's amount, then Savings' value. */
export function heldAmounts(
  holdings: readonly PreviousHolding[],
  amount: (atomic: bigint) => string,
): string {
  return holdings
    .filter(held)
    .map((holding) => {
      if (holding.kind === "main") return amount(holding.amount)
      return holding.value === undefined
        ? copy.savingsUnpriced
        : copy.inSavings(amount(holding.value))
    })
    .join(" and ")
}

/**
 * The Passkeys panel's row for funds that reached the account the wallet ran on before its backup
 * passkey: a check when the user asks, and a move of what it finds. Closing the panel stops a move
 * before its next prompt.
 */
export function PreviousAccountCheckRow() {
  const watcher = getPreviousAccountWatcher()
  const state = useStore(watcher.state)
  const saved = useStore(previousAccountAddress)
  const wallet = useResource(useSession().wallet)
  const rotations = useBackupRotations()
  const tries = useStore(streak)
  const [hideBal] = useHideBalances()
  const [checking, setChecking] = useState(false)
  const leave = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    leave.current = controller
    return () => controller.abort()
  }, [])
  if (!state.address && !saved) return null

  const view = previousAccountView(state, rotations, tries)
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
  const move = () =>
    void watcher
      .move({ cap: tries.cap, signal: leave.current?.signal })
      .then(count, (err: unknown) => console.warn("[previousAccount] move did not start", err))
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

/** Test seam: a new page session, with no refusals counted. */
export function resetPreviousAccountRowForTests(): void {
  streak.set({ refusals: 0 })
}
