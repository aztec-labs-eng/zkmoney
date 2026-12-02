/** A split share's words, as the bell and the share's pay sheet show them. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { PaymentRequest } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import { toCents, usdFromCents } from "../format"
import payCopy from "../contacts/PayConfirmForm.copy"
import landingCopy from "./SplitLandingScreen/SplitLandingScreen.copy"
import copy from "./SharePaySheet/SharePaySheet.copy"

type Share = Pick<PaymentRequest, "contactTag" | "note" | "amountAtomic" | "tokenDecimals">

/** The share's amount in dollars, its cents rounded up so the payer never sends short. */
export const shareRequestAmount = (share: Pick<Share, "amountAtomic" | "tokenDecimals">): string =>
  usdFromCents(
    toCents(BigInt(share.amountAtomic ?? 0), share.tokenDecimals ?? DEFAULT_DECIMALS, true),
  )

/** The pay sheet's words, from the share as the requests read it. */
export function sharePayWords(share: Share) {
  const amount = shareRequestAmount(share)
  const tag = share.contactTag
  return {
    title: fmt(landingCopy.payTag, { tag }),
    caption: share.note
      ? fmt(landingCopy.yourShareOf, { note: share.note })
      : landingCopy.yourShare,
    amount,
    pay: fmt(payCopy.pay, { amount }),
    paid: fmt(copy.paid, { amount }),
    seen: share.note ? fmt(copy.seen, { tag, note: share.note }) : fmt(copy.seenUntitled, { tag }),
  }
}
