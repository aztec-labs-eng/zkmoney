export default {
  title: "Buy with cash",
  /** The entry rows on the coin picker and the address sheet. */
  entryHint: "Pay by Revolut, Wise, Cash App and more, through Peer.",
  close: "Close",
  subtitle: "Pick how you'll pay. Peer finds a seller, and the USDC lands in your private balance.",
  /** The currencies Peer takes each app in. */
  hints: {
    revolut: "USD, EUR, GBP and more",
    wise: "USD, EUR, GBP and more",
    cashapp: "USD",
    zelle: "USD",
    chime: "USD",
    monzo: "GBP",
    n26: "EUR",
    mercadopago: "ARS",
  } as Record<string, string>,
  preparing: "Preparing your deposit address…",
  recipient: "Peer sends USDC on {chain} to {address}. Its fees come out of the amount.",
} as const
