/** A request's words, a split share or not, as the bell and its pay sheet show them. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { PaymentRequest } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import { toCents, usdFromCents } from "../format"
import landingCopy from "./SplitLandingScreen/SplitLandingScreen.copy"
import copy from "./SharePaySheet/SharePaySheet.copy"

type Share = Pick<
  PaymentRequest,
  "contactTag" | "note" | "amountAtomic" | "tokenDecimals" | "splitShare"
>

/** The share's amount in dollars, its cents rounded up so the payer never sends short. */
export const shareRequestAmount = (share: Pick<Share, "amountAtomic" | "tokenDecimals">): string =>
  usdFromCents(
    toCents(BigInt(share.amountAtomic ?? 0), share.tokenDecimals ?? DEFAULT_DECIMALS, true),
  )

/**
 * The pay sheet's words, from the request it pays. `name` is the requester as the payer knows
 * them: the name they saved, else the @tag. A split share reads as the payer's share of its bill.
 */
export function sharePayWords(share: Share, name: string) {
  const amount = shareRequestAmount(share)
  const { note } = share
  return {
    title: fmt(copy.payName, { name }),
    caption: share.splitShare
      ? note
        ? fmt(landingCopy.yourShareOf, { note })
        : landingCopy.yourShare
      : note ?? null,
    amount,
    pay: landingCopy.pay,
    paid: fmt(copy.paid, { amount }),
    seen: !share.splitShare
      ? fmt(copy.seenRequest, { name })
      : note
      ? fmt(copy.seen, { name, note })
      : fmt(copy.seenUntitled, { name }),
  }
}

/** An account's row, as far as paying a request reads it. */
export type SentRow = { action: string; status: string; requestId?: string }

/** One source of the account's rows, as it has loaded or failed to read. */
export type SentRows = { records: readonly SentRow[]; loaded: boolean; failed: boolean }

/**
 * Whether a send of the account's carries request `id` and has not failed: the share is paid from
 * here, as the requests read an incoming request's status.
 */
export const shareSent = (rows: readonly SentRow[], id: string): boolean =>
  rows.some(
    (tx) =>
      tx.action === "send" &&
      tx.status !== "failed" &&
      tx.requestId?.toLowerCase() === id.toLowerCase(),
  )

/**
 * Whether the account's sends pay request `id`, from each source of its rows. A source still loading
 * or that failed to read leaves it unknown, `undefined`, unless another already shows the send.
 */
export function shareSentIn(sources: readonly SentRows[], id: string): boolean | undefined {
  if (sources.some((rows) => shareSent(rows.records, id))) return true
  return sources.every((rows) => rows.loaded && !rows.failed) ? false : undefined
}

/**
 * Whether a share opened from its split's link reads paid: its request reads fulfilled, or the
 * account's sends pay it. `undefined` while that is unknown, which keeps Pay off.
 */
export const linkSharePaid = (
  tagged: Pick<PaymentRequest, "status"> | undefined,
  sources: readonly SentRows[],
  id: string,
): boolean | undefined => tagged?.status === "fulfilled" || shareSentIn(sources, id)
