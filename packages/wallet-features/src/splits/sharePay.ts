import type { PaymentRequest } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import { toCents, usdFromCents } from "../format"
import landingCopy from "./SplitLandingScreen/SplitLandingScreen.copy"
import copy from "./SharePaySheet/SharePaySheet.copy"

type Share = Pick<
  PaymentRequest,
  "contactTag" | "note" | "amountAtomic" | "tokenDecimals" | "splitShare"
>

export const shareRequestAmount = (share: Pick<Share, "amountAtomic" | "tokenDecimals">): string =>
  usdFromCents(toCents(BigInt(share.amountAtomic), share.tokenDecimals, true))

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

export type SentRow = { action: string; status: string; requestId?: string }

export type SentRows = { records: readonly SentRow[]; loaded: boolean; failed: boolean }

export const shareSent = (rows: readonly SentRow[], id: string): boolean =>
  rows.some(
    (tx) =>
      tx.action === "send" &&
      tx.status !== "failed" &&
      tx.requestId?.toLowerCase() === id.toLowerCase(),
  )

export function shareSentIn(sources: readonly SentRows[], id: string): boolean | undefined {
  if (sources.some((rows) => shareSent(rows.records, id))) return true
  return sources.every((rows) => rows.loaded && !rows.failed) ? false : undefined
}

export const linkSharePaid = (
  tagged: Pick<PaymentRequest, "status"> | undefined,
  sources: readonly SentRows[],
  id: string,
): boolean | undefined => tagged?.status === "fulfilled" || shareSentIn(sources, id)
