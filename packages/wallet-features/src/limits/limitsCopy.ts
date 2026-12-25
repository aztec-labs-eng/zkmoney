/** Every line the About limits sheet shows, including the lines other screens add to it. */

export const SHEET_TITLE = "About limits"
export const CHECK_AGAIN = "Check again"
export const UNAVAILABLE = "Unavailable"
export const MORE_INFO = "See more information about limits"
export const ABOUT_THIS_WAIT = "About this wait"

// Maximum per transaction

export const LIMIT_TITLE = "Maximum per payment"
export const LIMIT_ROW = { send: "Per send", deposit: "Per deposit", withdrawal: "Per withdrawal" }

export const LIMIT_NOTE = "No daily limit or total balance limit."
/** Under a verified account's withdrawal limit; `limit` is the published one. */
export const higherWithdrawalLimitNote = (limit: string) =>
  `The higher withdrawal limit is for DAI on Ethereum, without added ETH for network fees. Other withdrawals stop at ${limit}.`

export const MAX_SEND_ROW = { send: "Maximum send amount", received: "Maximum received" }
export const CHECKING = "Checking…"

export const swapCreditNote = (symbol: string, into: string) =>
  `${symbol} is swapped to ${into} at the market rate, so the ${into} credited can differ.`

// Shared deposit capacity

export const CAPACITY_TITLE = "Shared deposit capacity"
export const CAPACITY_CHECKING = "Checking capacity…"
export const CAPACITY_UNAVAILABLE = "Capacity could not be checked."
export const CAPACITY_FRESH = "Capacity up to date"
export const CAPACITY_STALE = "Capacity out of date"
export const CAPACITY_UNSUPPORTED = "Capacity can't be checked on this network."

// What a funding surface says about capacity for its amount

export const CAPACITY_FITS = "Fits the current capacity."
export const CAPACITY_LOW = "Network capacity is low."
export const CAPACITY_NONE = "No network capacity is available right now."
export const notCurrent = (figure: string) => `${figure} (not current)`
export const CAPACITY_AGED = "This capacity reading is out of date."
export const CAPACITY_OLD_HEAD = "The capacity reading looks out of date."
export const CHECK_DEVICE_CLOCK =
  "Check that your device's date and time are correct, then check again."
export const CAPACITY_STALLED_HEAD = "The network's latest data has not changed for a while."
export const CAPACITY_BEHIND_HEAD = "The network answered with older data."
export const CHECK_AGAIN_SOON = "Check again in a moment."
export const CAPACITY_NOT_CHECKABLE = "Capacity can't be checked for this deposit."
export const capacityNotCheckableFor = (symbol: string) =>
  `Capacity can't be checked for ${symbol} deposits right now.`
export const OVER_CEILING =
  "This amount can't fit the network's deposit capacity, even when it is full."
export const capacityNeeds = (what: "deposit" | "payment", needs: string, available: string) =>
  `${
    what === "payment" ? "This payment" : "This deposit"
  } needs ${needs}; ${available} is available now.`
export const NO_AUTOMATIC_REFILL = "No automatic refill is configured."
export const REFILL_UNDER_A_MINUTE =
  "Enough capacity in less than 1 minute, if no one else uses it."
export const refillInMinutes = (minutes: string) =>
  `Enough capacity in about ${minutes} min, if no one else uses it.`
export const REFILLS_CONTINUOUSLY = "Capacity refills continuously. Check again later."

export const CAPACITY_ROW = {
  available: "Available",
  total: "Total capacity",
  rate: "Refill rate",
  checked: "Last checked",
}

export const NO_REFILL = "No automatic refill"
export const rateUnderCent = (symbol: string) => `Less than 0.01 ${symbol} per minute`
export const ratePerMinute = (amount: string) => `${amount} per minute`

export const CAPACITY_DISCLOSURE =
  "Capacity is shared by everyone and refills continuously. It does not reset at midnight."
export const NO_REFILL_DISCLOSURE =
  "Capacity is shared by everyone. No automatic refill is configured. It does not reset at midnight."
export const WITHDRAWALS_NOTE = "Withdrawals do not restore deposit capacity."
export const CAPACITY_NOT_RESERVED_NOTE =
  "Sending doesn't reserve capacity. If it runs out first, processing waits and your money stays at the deposit address."
export const ADDRESS_RECHECK_NOTE =
  "Anyone with this address can still send to it, and the wallet can't stop that deposit. A saved address or QR code doesn't keep this capacity check, so check again before each deposit."

export const swapCapacityNote = (settlement: string, symbol: string) =>
  `Maximum send amount for current capacity unavailable: the ${settlement} credited from ${symbol} is set by the swap.`

// Sponsored transactions

export const SPONSORSHIP_TITLE = "Sponsored payments"

export const ALLOWANCE_SCOPE =
  "zk.money pays the network fee for sends, paylinks, withdrawals and deposit addresses."

export const SPONSORSHIP_STATUS = {
  loading: "Checking sponsored payments…",
  unavailable: "Sponsored payments could not be checked.",
  unsupported: "Sponsored payment details are not available for this deployment.",
  noAccount: "Sponsored payments come with a zk.money account.",
  renewalUnknown: "Renewal status unknown",
  spent: "No sponsored payments left",
}

export const usesLeft = (uses: number) =>
  `${uses} sponsored ${uses === 1 ? "payment" : "payments"} left`

export const SPONSORSHIP_ROW = {
  firstAllowance: "First allowance",
  allowance: "Allowance",
  usedByYou: "Used by your payments",
  usedByAddresses: "Used by deposit addresses",
  renews: "Renews",
}

export const RENEWS_VALUE = { unknown: "Unknown", no: "No", whenUsedUp: "When used up" }
export const renewsAfterUsedUp = (period: string) => `${period} after being used up`

export const RENEWAL_UNKNOWN_NOTE =
  "We can't confirm renewal yet. Your next eligible payment may start a new allowance."

// The notice under an amount over a limit

export const OVER_LIMIT = "Over the limit"
export const maximumNow = (operation: string, maximum: string) =>
  `The most you can ${operation} right now is ${maximum}.`
export const overPublicLimit = (limit: string) => `Over the ${limit} limit`
export const overNetworkMaximum = (operation: string) =>
  `Over the network's maximum per ${operation}`
