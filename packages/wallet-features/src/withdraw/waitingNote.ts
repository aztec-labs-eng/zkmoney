/**
 * Why an in-flight withdrawal is still waiting. Each post-mine phase waits on a different thing —
 * the Aztec tx, Ethereum accepting the withdrawal, a relayer's release, or the user's own release
 * tx — and only the first of those leaves the balance untouched, so the note says which one it is
 * and whether the amount is already gone. `finalizing_l1` splits on `finalizeTxHash`, and
 * `swapping` on `swapExecuteTxHash`: a transaction already in flight waits on itself, not on a
 * relayer. Which exit the wait has opened is front-core's `withdrawalWait`.
 */
import type {
  WithdrawalRecord,
  WithdrawalReleaseEta,
  WithdrawalWait,
} from "@obsidion/front-core/headless"
import chainsCopy from "../chains.copy"
import { fmt } from "../fmt"
import copy from "./waitingNote.copy"
import { unswappableCopy } from "./unswappableCopy"
import { etaLabel } from "./withdrawalSpeed"
import { withdrawalFailureText } from "./withdrawalFailure"

/** Undefined where there is no wait left to explain: a released withdrawal, or one with no error to show. */
export function waitingNote(record: WithdrawalRecord, wait: WithdrawalWait): string | undefined {
  switch (record.phase) {
    case "submitting":
      return record.l2TxHash ? copy.submitting : copy.proving
    case "l2_mined":
    case "awaiting_proven":
      // A bridge-out names its destination; every other withdrawal lands on Ethereum.
      return withSwapLeg(
        fmt(copy.releasing, { chain: record.bridgeOut?.chainName ?? chainsCopy.ethereum }),
        wait,
      )
    case "finalizing_l1":
      if (record.finalizeTxHash) return withSwapLeg(copy.awaitingOwnFinalization, wait)
      return withSwapLeg(
        wait.selfFinalize || wait.executorExit
          ? `${copy.awaitingRelayer} ${copy.sendItYourself}`
          : wait.recoverStablecoin
          ? `${copy.awaitingRelayer} ${copy.takeItAsDai}`
          : copy.awaitingRelayer,
        wait,
      )
    case "swapping":
      if (record.swapExecuteTxHash) return copy.awaitingOwnSwap
      return wait.selfSwap ? `${copy.awaitingSwap} ${copy.runItYourself}` : copy.awaitingSwap
    case "bridging":
      return copy.awaitingBridge
    case "recoverable":
      return unswappableCopy(record, wait)
    case "failed":
      return withdrawalFailureText(record)
    case "done":
    case "recovered":
      return undefined
  }
}

/** "…, about 12 min left." once the burn has landed; "…, usually in about 25 min." before. */
const releasesIn = (eta: WithdrawalReleaseEta) => {
  const about = etaLabel(eta.seconds).replace(/^About/, "about")
  return fmt(eta.remaining ? copy.releasesLeft : copy.releasesUsually, { about })
}

/**
 * A cash-out visitor's wait once the burn is sent, until it ends. The page has no activity list, so
 * this note is where a late release names the exit the page offers.
 */
export function releaseNote(
  record: WithdrawalRecord,
  wait: WithdrawalWait,
  /** The release's timing where the page has it; the note names no wait without one. */
  eta?: WithdrawalReleaseEta,
): string | undefined {
  if (record.phase === "recoverable") return unswappableCopy(record, wait)
  if (!record.l2TxHash || wait.ended) return
  if (wait.selfFinalize || wait.executorExit)
    return withSwapLeg(`${copy.releaseDelayed} ${copy.releaseItYourself}`, wait)
  if (wait.selfSwap) return `${copy.releaseDelayed} ${copy.swapItYourself}`
  if (wait.delayed) return copy.releaseDelayed
  return withSwapLeg(eta ? releasesIn(eta) : copy.releasesOnItsOwn, wait)
}

// The released DAI is swapped before it reaches the recipient — say so wherever a note promises the release.
function withSwapLeg(note: string, { output }: Pick<WithdrawalWait, "output">): string {
  return output ? `${note} ${fmt(copy.swapLeg, { output })}` : note
}
