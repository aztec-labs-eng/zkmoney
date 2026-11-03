export default {
  title: "Buy with cash",
  /** The entry rows on the coin picker and the address sheet. */
  entryHint: "Pay by Revolut, Wise, Cash App, Venmo and more, through Peer.",
  close: "Close",
  subtitle: "Pick how you'll pay. Peer finds a seller, and the USDC lands in your private balance.",
  /** The currencies Peer takes each app in. */
  hints: {
    revolut: "USD, EUR, GBP and more",
    wise: "USD, EUR, GBP and more",
    cashapp: "USD",
    zelle: "USD",
    monzo: "GBP",
    n26: "EUR",
    venmo: "USD",
    paypal: "USD, EUR, GBP and more",
  } as Record<string, string>,
  stake: "{currencies} · needs a stake",
  other: "Other apps",
  otherHint: "More on Peer",
  preparing: "Preparing your deposit address…",
  recipient: "Peer sends USDC on {chain} to {address}. Its fees come out of the amount.",
  stakeNote:
    "Peer asks Venmo and PayPal buyers to lock USDC as large as the order for 14 days, in case the payment is reversed.",
} as const
