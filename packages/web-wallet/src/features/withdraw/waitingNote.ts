/**
 * The words for why an in-flight withdrawal is still waiting, and for a cash-out visitor's wait.
 * front-core's `withdrawalWait` and `releaseWait` decide which wait it is; the note says which one
 * and whether the amount is already gone.
 */
import {
  releaseWait,
  withdrawalWait,
  type WithdrawalRecord,
  type WithdrawalReleaseEta,
} from "@obsidion/front-core"
import { fmt } from "@obsidion/front-core"
import chainsCopy from "../../ui/chains.copy"
import copy from "./waitingNote.copy"
import { unswappableCopy } from "./unswappableCopy"
import { etaLabel } from "./WithdrawalSpeedPicker"
import { withdrawalFailureText } from "./withdrawalFailure"

const PROVING =
  "Your device is proving this withdrawal privately. The amount is still in your balance."

const SUBMITTING =
  "Waiting for the Aztec transaction to be mined. The amount is still in your balance until then."

const RELEASING =
  "The amount has been deducted from your balance. This withdrawal is being released to {chain}, which can take up to 40 minutes. Once {chain} accepts it, a relayer sends the funds to the recipient."

const AWAITING_RELAYER =
  "The amount has been deducted from your balance and Ethereum has accepted this withdrawal. Waiting for a relayer to send the transaction that pays the recipient."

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
  const wait = withdrawalWait(record, Date.now())
  if (!wait) return undefined
  switch (wait.kind) {
    case "proving":
      return PROVING
    case "submitting":
      return SUBMITTING
    case "releasing":
      return withSwapLeg(
        fmt(RELEASING, { chain: wait.chainName ?? chainsCopy.ethereum }),
        wait.swappedTo,
      )
    case "awaiting-own-finalization":
      return withSwapLeg(AWAITING_OWN_FINALIZATION, wait.swappedTo)
    case "awaiting-relayer":
      return withSwapLeg(
        wait.selfFinalize ? `${AWAITING_RELAYER} ${SEND_IT_YOURSELF}` : AWAITING_RELAYER,
        wait.swappedTo,
      )
    case "awaiting-own-swap":
      return AWAITING_OWN_SWAP
    case "awaiting-swap":
      return wait.selfExecute ? `${AWAITING_SWAP} ${RUN_IT_YOURSELF}` : AWAITING_SWAP
    case "bridging":
      return copy.awaitingBridge
    case "recoverable":
      return unswappableCopy(record)
    case "failed":
      return withdrawalFailureText(record)
  }
}

const RELEASES_ON_ITS_OWN =
  "Ethereum releases the funds on its own. Reopen this link to check on it."
/** "…, about 12 min left." once the burn has landed; "…, usually in about 25 min." before. */
const releasesIn = (eta: WithdrawalReleaseEta) => {
  const about = etaLabel(eta.seconds).replace(/^About/, "about")
  const when = eta.remaining ? `${about} left` : `usually in ${about}`
  return `Ethereum releases the funds on its own, ${when}. Reopen this link to check on it.`
}
const RELEASE_DELAYED = "This is taking longer than usual."
const RELEASE_IT_YOURSELF = `${RELEASE_DELAYED} No relayer has released it, so you can send the Ethereum transaction that does it yourself.`
const SWAP_IT_YOURSELF = `${RELEASE_DELAYED} No relayer has run the swap, so you can run it yourself.`

/** A cash-out visitor's wait once the burn is sent, until it ends. */
export function releaseNote(
  record: WithdrawalRecord,
  now: number = Date.now(),
  /** The release's timing where the page has it; the note names no wait without one. */
  eta?: WithdrawalReleaseEta,
): string | undefined {
  const wait = releaseWait(record, now, eta)
  if (!wait) return undefined
  switch (wait.kind) {
    case "recoverable":
      return unswappableCopy(record)
    case "release-it-yourself":
      return withSwapLeg(RELEASE_IT_YOURSELF, wait.swappedTo)
    case "swap-it-yourself":
      return SWAP_IT_YOURSELF
    case "delayed":
      return RELEASE_DELAYED
    case "releases-on-its-own":
      return withSwapLeg(wait.eta ? releasesIn(wait.eta) : RELEASES_ON_ITS_OWN, wait.swappedTo)
  }
}

// The release pays a swap escrow, not the recipient — say so wherever a note promises the release.
function withSwapLeg(note: string, swappedTo: string | undefined): string {
  return swappedTo
    ? `${note} The released funds are swapped to ${swappedTo} before they reach the recipient.`
    : note
}
