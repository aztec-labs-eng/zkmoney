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

export function waitingNote(record: WithdrawalRecord, wait: WithdrawalWait): string | undefined {
  switch (record.phase) {
    case "submitting":
      return record.l2TxHash ? copy.submitting : copy.proving
    case "l2_mined":
    case "awaiting_proven":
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

const releasesIn = (eta: WithdrawalReleaseEta) => {
  const about = etaLabel(eta.seconds).replace(/^About/, "about")
  return fmt(eta.remaining ? copy.releasesLeft : copy.releasesUsually, { about })
}

export function releaseNote(
  record: WithdrawalRecord,
  wait: WithdrawalWait,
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

function withSwapLeg(note: string, { output }: Pick<WithdrawalWait, "output">): string {
  return output ? `${note} ${fmt(copy.swapLeg, { output })}` : note
}
