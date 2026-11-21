import { INTERRUPTED_ERRORS, type OperationFailureCause } from "@obsidion/front-core"
import { claimWindowRevertCopy } from "../paylink/claimWindow"
import type { OperationFlow } from "./operations"

interface FlowCopy {
  /**
   * Row title while it runs, before the summary ("Sending", "$25 to @alice"); also the working
   * beat's label while it runs as a child operation.
   */
  live: string
  /** Settled row title; none where no settled row is due. */
  settled?: string
  failed: string
  /** A transaction button's label while this runs: local proving is single-flight. */
  busy: string
  icon: string
  /** Who reports the ending: the panel off the operation, or the flow's own record's rows. */
  outcome: "operation" | "record"
  /** Row text for a failure the store recorded itself; `null` writes no row. */
  causes: Readonly<Record<OperationFailureCause, string | null>>
  /** Row text for a failure the flow threw: its message stays on the record, never on screen. */
  thrown: string
  /** Row text for a thrown failure the flow can name. */
  describeError?: (error: string) => string | undefined
}

/**
 * `balanceKept`: the amount came out of the balance, so the user needs to hear it is still there.
 * `interrupted` is the activity row's own tab-close text, where the flow writes one.
 */
function failures(balanceKept: boolean, interrupted?: string): Pick<FlowCopy, "causes" | "thrown"> {
  const kept = balanceKept ? " The amount is still in your balance." : ""
  return {
    causes: {
      interrupted: interrupted ?? `The tab closed before it was sent.${kept}`,
      dropped: `The network turned it down.${kept}`,
    },
    thrown: `It didn't go through.${kept}`,
  }
}

export const OPERATION_COPY: Readonly<Record<OperationFlow, FlowCopy>> = {
  "send": {
    live: "Sending",
    settled: "Sent",
    failed: "Send failed",
    busy: "Waiting for your send to finish",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true, INTERRUPTED_ERRORS.send),
  },
  "withdraw": {
    live: "Withdrawing",
    failed: "Withdrawal failed",
    busy: "Waiting for your withdrawal to finish",
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(true),
  },
  "savings": {
    live: "Moving",
    failed: "Move failed",
    busy: "Waiting for your move to finish",
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(true),
  },
  "paylink-create": {
    live: "Creating",
    settled: "Paylink created",
    failed: "Paylink failed",
    busy: "Waiting for your new paylink to be created",
    icon: "link",
    outcome: "operation",
    ...failures(true, INTERRUPTED_ERRORS.paylinkCreate),
  },
  "paylink-claim": {
    live: "Receiving",
    settled: "Received",
    failed: "Claim failed",
    busy: "Waiting for your paylink claim to finish",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false, INTERRUPTED_ERRORS.paylinkClaim),
    describeError: (error) => claimWindowRevertCopy(error)?.message,
  },
  "paylink-claim-l1": {
    live: "Withdrawing",
    failed: "Withdrawal failed",
    busy: "Waiting for your withdrawal to finish",
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
  },
  "paylink-reclaim": {
    live: "Recovering",
    settled: "Paylink recovered",
    failed: "Recovery failed",
    busy: "Waiting for your paylink recovery to finish",
    icon: "arrow.uturn.backward",
    outcome: "operation",
    ...failures(false),
  },
  "deposit": {
    live: "Preparing",
    failed: "Deposit address failed",
    busy: "Waiting for your deposit address",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "request-link": {
    live: "Publishing",
    settled: "Request link ready",
    failed: "Request link not published",
    busy: "Waiting for your request link",
    icon: "link",
    outcome: "operation",
    causes: {
      interrupted: "The tab closed before it was sent. Share again for a new link.",
      dropped: "The network turned it down. Share again for a new link.",
    },
    thrown: "It didn't go through. Share again for a new link.",
  },
  "migration": {
    live: "Upgrading",
    failed: "Upgrade failed",
    busy: "Waiting for your upgrade",
    icon: "arrow.up.right",
    outcome: "record",
    ...failures(false),
  },
  // Only saved records carry this flow: a migration's arrival address, published before its burn.
  "migration-arrival": {
    live: "Publishing your new address",
    failed: "Couldn't publish your new address",
    busy: "Waiting for your new address",
    icon: "arrow.down.left",
    outcome: "operation",
    // It runs before the burn: nothing moved, and the move is offered again.
    causes: { interrupted: null, dropped: null },
    thrown: "Nothing moved. You can try again.",
    describeError: () => "Nothing moved. You can try again.",
  },
  "doubler-play": {
    live: "Flipping",
    settled: "Flipped",
    failed: "Flip failed",
    busy: "Waiting for your flip",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "doubler-claim": {
    live: "Claiming your winnings",
    settled: "Winnings received",
    failed: "Couldn't claim your winnings",
    busy: "Waiting for your winnings",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Background: nothing lists it. It moves winnings someone else's settle left on a bet account.
  "doubler-sweep": {
    live: "Moving winnings",
    failed: "Couldn't move winnings",
    busy: "Waiting for your winnings",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "doubler-open": {
    live: "Opening a game",
    settled: "Game open",
    failed: "Couldn't open the game",
    busy: "Waiting for your game to open",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  // Proposed copy, pending review, for the red envelope flows below.
  "red-envelope-open": {
    live: "Sending a red envelope",
    settled: "Red envelope sent",
    failed: "Couldn't send the red envelope",
    busy: "Waiting for your red envelope",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "red-envelope-claim": {
    live: "Opening a red envelope",
    settled: "Red envelope opened",
    failed: "Couldn't open the red envelope",
    busy: "Waiting for your red envelope to open",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Background: nothing lists it. It settles the claims waiting for a drand round.
  "red-envelope-settle": {
    live: "Sealing your share",
    failed: "Couldn't seal your share",
    busy: "Waiting for your share",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "red-envelope-share": {
    live: "Receiving your share",
    settled: "Red envelope share received",
    failed: "Couldn't receive your share",
    busy: "Waiting for your share",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Background: nothing lists it. It moves a share someone else's settle left on a claim address.
  "red-envelope-sweep": {
    live: "Moving your share",
    failed: "Couldn't move your share",
    busy: "Waiting for your share",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "red-envelope-refund": {
    live: "Sending the rest back",
    settled: "The rest went back",
    failed: "Couldn't send the rest back",
    busy: "Waiting for the rest to go back",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy, pending review.
  "doubler-withdraw-pot": {
    live: "Withdrawing your pot",
    settled: "Pot withdrawn",
    failed: "Couldn't withdraw the pot",
    busy: "Waiting for your pot",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy, pending review.
  "flip-request-open": {
    live: "Opening your request",
    settled: "Request open",
    failed: "Couldn't open the request",
    busy: "Waiting for your request to open",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(true),
  },
  // Proposed copy, pending review.
  "flip-request-flip": {
    live: "Flipping",
    settled: "Flipped",
    failed: "Flip failed",
    busy: "Waiting for your flip",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  // Proposed copy, pending review.
  "flip-request-settle": {
    live: "Settling flip",
    settled: "Flip settled",
    failed: "Couldn't settle the flip",
    busy: "Waiting for your flip to settle",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy, pending review.
  "doubler-settle": {
    live: "Settling the last flip",
    settled: "Flip settled",
    failed: "Couldn't settle the flip",
    busy: "Waiting for the flip to settle",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy, pending review.
  "doubler-expire": {
    live: "Moving the pot into the treasury",
    settled: "Pot moved into the treasury",
    failed: "Couldn't move the pot",
    busy: "Waiting for the pot to move",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy, pending review.
  "doubler-withdraw": {
    live: "Withdrawing treasury",
    settled: "Treasury withdrawn",
    failed: "Couldn't withdraw the treasury",
    busy: "Waiting for your treasury withdrawal",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Proposed copy for hot potato, pending review.
  "hot-potato-open": {
    live: "Opening a hot potato",
    settled: "Hot potato open",
    failed: "Couldn't open the hot potato",
    busy: "Waiting for your hot potato to open",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  // Proposed copy, pending review: the Long shot game's operations.
  "longshot-bet": {
    live: "Taking your shot",
    settled: "Shot taken",
    failed: "Shot failed",
    busy: "Waiting for your shot",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "hot-potato-grab": {
    live: "Grabbing the hot potato",
    settled: "Grabbed the hot potato",
    failed: "Grab failed",
    busy: "Waiting for your grab",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "hot-potato-settle": {
    live: "Settling the hot potato",
    settled: "Hot potato settled",
    failed: "Couldn't settle the hot potato",
    busy: "Waiting for the settle",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "hot-potato-sweep": {
    live: "Moving your winnings",
    settled: "Winnings received",
    failed: "Couldn't move your winnings",
    busy: "Waiting for your winnings",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "longshot-claim": {
    live: "Claiming your winnings",
    settled: "Winnings received",
    failed: "Couldn't claim your winnings",
    busy: "Waiting for your winnings",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "hot-potato-cancel": {
    live: "Cancelling the hot potato",
    settled: "Hot potato cancelled",
    failed: "Couldn't cancel the hot potato",
    busy: "Waiting for the cancel",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  // Background: nothing lists it. It moves winnings someone else's settle left on a bet account.
  "longshot-sweep": {
    live: "Moving winnings",
    failed: "Couldn't move winnings",
    busy: "Waiting for your winnings",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
  "longshot-open": {
    live: "Opening a game",
    settled: "Game open",
    failed: "Couldn't open the game",
    busy: "Waiting for your game to open",
    icon: "arrow.up.right",
    outcome: "operation",
    ...failures(true),
  },
  "longshot-withdraw": {
    live: "Withdrawing treasury",
    settled: "Treasury withdrawn",
    failed: "Couldn't withdraw the treasury",
    busy: "Waiting for your treasury withdrawal",
    icon: "arrow.down.left",
    outcome: "operation",
    ...failures(false),
  },
}

export function flowCopy(flow: string): FlowCopy {
  return OPERATION_COPY[flow as OperationFlow] ?? OPERATION_COPY.send
}
