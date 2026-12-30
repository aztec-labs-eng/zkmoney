/** A share's line on its split's page and the words of the split's code, as every front shows them. */
import { fmt } from "../fmt"
import copy from "./SplitScreen/SplitScreen.copy"

export interface ShareWords {
  status: "paid" | "paidOutside" | "claimed" | "owed"
  via?: "zkMoney" | "wallet"
  /** The payer's @tag, without the @. */
  tag?: string
  /** When it was paid, as the front words a time. */
  at?: string
  amount: string
  /** The way the payer said they paid with, while it is still saved. */
  method?: { name: string; inline: string }
  /** The share's request didn't reach its payer's wallet. */
  unsent?: boolean
  /** The page names the amount elsewhere, as an even split does, so the line leaves it out. */
  even: boolean
}

const joined = (first: string | undefined, second: string | undefined) =>
  first && second ? fmt(copy.line, { first, second }) : first ?? second

/** The line under a share's title: how it was paid, how its payer says they paid, or who owes it. */
export function shareLine(share: ShareWords): string | undefined {
  const { status, via, at, amount, method, unsent, even } = share
  const tag = share.tag ? fmt(copy.tag, { tag: share.tag }) : undefined
  switch (status) {
    case "paidOutside":
      return joined(method?.name, copy.confirmedByYou)
    case "paid":
      return joined(via === "wallet" ? copy.cryptoWallet : tag, at)
    case "claimed":
      if (!method) return copy.saysPaidAnotherWay
      return even
        ? fmt(copy.saysPaid, { method: method.inline })
        : fmt(copy.saysPaidAmount, { amount, method: method.inline })
    case "owed":
      return unsent ? copy.notSent : joined(tag, copy.hasntPaid)
  }
}

/** Whom a split's code asks and how they can pay. `each`: what every share asks, in an even split. */
export function codeWords(each: string | undefined, hasWays: boolean) {
  if (each === undefined)
    return {
      title: copy.scanToPayYours,
      body: hasWays ? copy.ownAmount : copy.ownAmountNoWays,
    }
  return {
    title: copy.scanToPayShare,
    body: fmt(hasWays ? copy.eachPays : copy.eachPaysNoWays, { each }),
  }
}
