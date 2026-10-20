/** Every line the About limits sheet shows, including the lines other screens add to it. */

export const SHEET_TITLE = "About limits"
export const CHECK_AGAIN = "Check again"
export const UNAVAILABLE = "Unavailable"
export const MORE_INFO = "See more information about limits"

// Maximum per transaction

export const LIMIT_TITLE = "Maximum per transaction"
export const LIMIT_ROW = { send: "Per send", deposit: "Per deposit", withdrawal: "Per withdrawal" }

export const LIMIT_FEES_NOTE = "Fees count toward it."

export const LIMIT_SPLIT_NOTE = "No daily or balance limit. To move more, split it up."

export const MAX_SEND_ROW = { send: "Maximum send amount", received: "Maximum received" }
export const CHECKING = "Checking…"

export const swapCreditNote = (symbol: string, into: string) =>
  `${symbol} is swapped to ${into} at the market rate, so the ${into} credited can differ.`

// Sponsored transactions

export const SPONSORSHIP_TITLE = "Sponsored transactions"

export const ALLOWANCE_SCOPE =
  "zk.money pays the network fee for sends, payment links, withdrawals and deposit addresses. Deposit addresses are broadcast in the background and cost 1 transaction."

export const SPONSORSHIP_STATUS = {
  loading: "Checking sponsored transactions…",
  unavailable: "Sponsored transactions could not be checked.",
  unsupported: "Sponsored transaction details are not available for this deployment.",
  noAccount: "Sponsored transactions come with a zk.money account.",
  notSubscribed: "Sponsored transactions not started yet",
  renewalUnknown: "Renewal status unknown",
  spent: "No sponsored transactions left",
}

export const usesLeft = (uses: number) =>
  `${uses} sponsored ${uses === 1 ? "transaction" : "transactions"} left`

export const SPONSORSHIP_ROW = {
  firstAllowance: "First allowance",
  allowance: "Allowance",
  usedByYou: "Used by your transactions",
  usedByAddresses: "Used by deposit addresses",
  renews: "Renews",
}

export const RENEWS_VALUE = { unknown: "Unknown", no: "No", whenUsedUp: "When used up" }
export const renewsAfter = (period: string, since: "it opened" | "the last renewal") =>
  `When used up, ${period} after ${since}`

export const firstAllowanceNote = (maxTx: number) =>
  maxTx === 1
    ? "Your first sponsored transaction opens a one-use allowance and uses it."
    : `Your first sponsored transaction opens an allowance of ${maxTx} and uses one of them.`

export const RENEWAL_NOTE = "It does not reset at midnight."
export const NO_RENEWAL_NOTE = "This allowance does not renew."
export const RENEWAL_UNKNOWN_NOTE =
  "We can't confirm renewal yet. Your next eligible transaction may start a new allowance."
