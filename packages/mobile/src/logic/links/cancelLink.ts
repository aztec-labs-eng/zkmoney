import type { ActivityItem, EngineFailure, EngineReply } from "@obsidion/mobile-engine/protocol"
import { sheetStatus } from "../activity/activity.ts"
import {
  atNode,
  holdsNext,
  paymentSince,
  sheetBeat,
  type EnginePayment,
  type SheetBeat,
} from "../payment/payment.ts"

/** What the cancel sheet shows of a paylink the account made. */
export type CancelStep =
  /**
   * Cancel link, which takes the money back to the balance. `waitsForLast`: it waits for the last
   * payment to land, since the page runs one at a time.
   */
  | { kind: "confirm"; waitsForLast: boolean }
  /** The sheet can close from `sending`: the page carries the cancel on without it. */
  | { kind: "cancelling"; beat: SheetBeat }
  /** The money is back in the balance. */
  | { kind: "cancelled" }
  /** The cancel failed. Its `linkCancel` says when it could not have moved anything. */
  | { kind: "failed"; failure: EngineFailure }

/** The sheet's last Cancel link: when it asked the page, by the phone's clock, and the page's reply. */
export interface CancelAsked {
  at: number
  reply?: EngineReply<"cancelPaylink">
}

/**
 * The cancel sheet's step. Until the node has the cancel, the page's reply says how it ended: the
 * step does not follow the link's row, which changes as the page reads the link again. Once the
 * node has it, a failed reply can't say the cancel moved nothing, so its Operation says how it ends,
 * as a claim's does. A closed passkey sheet cancels nothing, and Cancel link asks again.
 */
export function cancelStep(
  asked: CancelAsked | undefined,
  payment: EnginePayment | undefined,
): CancelStep {
  const reply = asked?.reply
  if (!asked || (reply && !reply.ok && reply.failure.code === "aborted"))
    return { kind: "confirm", waitsForLast: holdsNext(payment) }
  if (reply?.ok) return { kind: "cancelled" }
  const since = paymentSince(payment, asked.at)
  const mine = since?.kind === "cancelPaylink" ? since : undefined
  if (mine && atNode(mine)) {
    if (mine.step === "settled" && mine.inBlock) return { kind: "cancelled" }
    // An Operation's failure holds only its code: a reply that knows why the cancel moved nothing wins.
    if (mine.step === "failed") {
      const decided = reply && !reply.ok && reply.failure.linkCancel ? reply.failure : undefined
      return { kind: "failed", failure: decided ?? mine.failure }
    }
    return { kind: "cancelling", beat: sheetBeat(mine) }
  }
  if (reply) return { kind: "failed", failure: reply.failure }
  return { kind: "cancelling", beat: sheetBeat(mine) }
}

/**
 * A failed cancel as the link's row shows it now: once a claim or another cancel moved the link's
 * money, the cancel reads as one the link outran, "Already claimed", not as a link that still holds
 * its money. Not a cancel the page lost, which may still land as this sheet's own refund.
 */
export function outrunCancel(step: CancelStep, link: ActivityItem): CancelStep {
  if (step.kind !== "failed" || step.failure.linkCancel || step.failure.code === "wallet.lost")
    return step
  const { tone } = sheetStatus(link)
  return tone === "paid" || tone === "cancelled"
    ? { ...step, failure: { ...step.failure, linkCancel: "spent" } }
    : step
}
