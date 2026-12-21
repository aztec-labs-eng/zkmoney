import type { LinkSplit } from "@obsidion/mobile-engine/protocol"
import { signedOutStep, type SignedOutStep } from "./signedOut.ts"

/** A share of the split as the sheet lists it, with the request Pay opens the pay sheet with. */
export interface SplitShareOffer {
  /** Its payer's name, absent for an open place. */
  name?: string
  /** Its amount as the list shows it, "$20.00". */
  shown: string
  paid: boolean
  /** The share as a request to the split's requester, which the send that pays it carries. */
  request: { id: string; amount: string; note?: string; requesterPin?: string; splitShare: true }
}

/** What a split link's sheet shows of the split the page holds. */
export type SplitStep =
  /** The page reads the split. */
  | { kind: "reading" }
  /** No split is on chain under the link yet: the page looks again every few seconds. */
  | { kind: "missing" }
  /** The link carries no split. */
  | { kind: "refused" }
  /** The read failed for want of the network: Try again reads it again. */
  | { kind: "failed" }
  | { kind: "cancelled" }
  /** Everyone has paid their share. */
  | { kind: "settled" }
  | SignedOutStep
  /** The signed-in account asked for the split, so it pays no share of it. */
  | { kind: "mine" }
  /** The account's sends already pay `share`. */
  | { kind: "sent"; share: SplitShareOffer }
  /**
   * The pay sheet opens on `share` at once, taken without a pick: the account's own, or the open
   * place.
   */
  | { kind: "pay"; share: SplitShareOffer }
  /** The shares still owed to pick from, who has paid, and the open places. */
  | {
      kind: "pick"
      choices: readonly SplitShareOffer[]
      paid: readonly { name: string; detail?: string }[]
      /** The open place a payer not on the list takes, when every open place asks the same. */
      open?: SplitShareOffer
      /** The open places by amount, when they differ, each paid or not. */
      places?: readonly SplitShareOffer[]
      /** No open place is owed: who isn't on the list asks the requester to add them. */
      ask: boolean
      /** Whether the account's sends pay a share is unknown yet, so no share opens the pay sheet. */
      checking: boolean
    }

/** The sheet's step for `view`, the `linkSplit` Store's value. */
export function splitStep(
  view: LinkSplit | undefined,
  { remembered }: { remembered: boolean },
): SplitStep {
  if (!view) return { kind: "reading" }
  if (view.refused) return { kind: "refused" }
  if (view.failed) return { kind: "failed" }
  if (view.missing) return { kind: "missing" }
  const { shares } = view
  if (view.reading || !shares) return { kind: "reading" }
  if (view.cancelled) return { kind: "cancelled" }
  if (view.settled) return { kind: "settled" }
  const signedOut = signedOutStep(view, remembered)
  if (signedOut) return signedOut
  if (view.mine) return { kind: "mine" }
  const offer = (index: number): SplitShareOffer => {
    const { name, shown, paid, requestId, amount } = shares[index]!
    return {
      ...(name !== undefined && { name }),
      shown,
      paid,
      request: {
        id: requestId,
        amount,
        ...(view.note && { note: view.note }),
        ...(view.requesterPin && { requesterPin: view.requesterPin }),
        splitShare: true,
      },
    }
  }
  if (view.sent !== undefined) return { kind: "sent", share: offer(view.sent) }
  if (view.taken !== undefined) return { kind: "pay", share: offer(view.taken) }
  return {
    kind: "pick",
    choices: (view.choices ?? []).map(offer),
    paid: view.paid ?? [],
    ...(view.places
      ? { places: view.places.map(offer) }
      : view.open !== undefined && { open: offer(view.open) }),
    ask: view.open === undefined && !view.own,
    checking: !!view.checking,
  }
}
