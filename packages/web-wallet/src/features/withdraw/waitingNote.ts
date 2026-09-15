/**
 * Why an in-flight withdrawal is still waiting. Each post-mine phase waits on a different thing —
 * the Aztec tx, the proof on Ethereum, a relayer's release, or the user's own release tx — and only
 * the first of those leaves the balance untouched, so the note says which one it is and whether the
 * amount is already gone. `finalizing_l1` splits on `finalizeTxHash`, and `swapping` on
 * `swapExecuteTxHash`: a transaction already in flight waits on itself, not on a relayer.
 */
import {
  canSelfExecuteSwap,
  canSelfFinalizeWithdrawal,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { unswappableCopy } from "./unswappableCopy"

const SUBMITTING =
  "Waiting for the Aztec transaction to be mined. The amount is still in your balance until then."

const SUBMITTING_UNCONFIRMED =
  "We couldn't confirm this withdrawal. It may already have left your balance, so wait for it to settle before withdrawing again."

const AWAITING_PROOF =
  "The amount has been deducted from your balance. This withdrawal is waiting to be proven, and once it is, the funds can be released to the recipient."

const AWAITING_RELAYER =
  "This withdrawal is proven and the amount has already been deducted from your balance. Waiting for a relayer to send the transaction that releases the funds to the recipient."

const SEND_IT_YOURSELF = "It's taking longer than usual, so you can send that transaction yourself."

const AWAITING_OWN_FINALIZATION =
  "Your finalization transaction has been sent. Waiting for it to confirm and for the funds to reach the recipient."

const AWAITING_SWAP =
  "The DAI has been released to the swap escrow. Waiting for a relayer to run the swap that pays the recipient."

const RUN_IT_YOURSELF = "It's taking longer than usual, so you can run the swap yourself."

const AWAITING_OWN_SWAP =
  "Your swap transaction has been sent. Waiting for it to confirm and for the recipient to be paid."

/** Undefined where there is no wait left to explain: a released withdrawal, or one with no error to show. */
export function waitingNote(record: WithdrawalRecord): string | undefined {
  switch (record.phase) {
    case "submitting":
      return record.dispatchUnconfirmed ? SUBMITTING_UNCONFIRMED : SUBMITTING
    case "l2_mined":
    case "awaiting_proven":
      return withSwapLeg(AWAITING_PROOF, record)
    case "finalizing_l1":
      if (record.finalizeTxHash) return withSwapLeg(AWAITING_OWN_FINALIZATION, record)
      return withSwapLeg(
        canSelfFinalizeWithdrawal(record)
          ? `${AWAITING_RELAYER} ${SEND_IT_YOURSELF}`
          : AWAITING_RELAYER,
        record,
      )
    case "swapping":
      if (record.swapExecuteTxHash) return AWAITING_OWN_SWAP
      return canSelfExecuteSwap(record) ? `${AWAITING_SWAP} ${RUN_IT_YOURSELF}` : AWAITING_SWAP
    case "recoverable":
      return unswappableCopy(record)
    case "failed":
      return record.error
    case "done":
    case "recovered":
      return undefined
  }
}

// The release pays a swap escrow, not the recipient — say so wherever a note promises the release.
function withSwapLeg(note: string, record: Pick<WithdrawalRecord, "swapOutput">): string {
  return record.swapOutput
    ? `${note} The released funds are swapped to ${record.swapOutput} before they reach the recipient.`
    : note
}
