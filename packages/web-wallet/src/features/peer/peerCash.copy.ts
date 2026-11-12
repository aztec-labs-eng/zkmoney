// Proposed copy for Peer Cash, pending review.
export default {
  /** Peer's platform ids, as people know the apps. An id missing here shows as it is. */
  apps: {
    revolut: "Revolut",
    wise: "Wise",
    cashapp: "Cash App",
    zelle: "Zelle",
    chime: "Chime",
    venmo: "Venmo",
    paypal: "PayPal",
    monzo: "Monzo",
    n26: "N26",
    mercadopago: "Mercado Pago",
  } as Record<string, string | undefined>,
  /** A cash-out as the wallet knows it, without reading Peer's order. */
  preparing: {
    withdrawing: "Waiting for your withdrawal to land",
    bridging: "Moving your USDC to Base",
    listed: "Listed on Peer",
  },
  /** Peer's order states. */
  states: {
    "awaiting-buyer": "Listed. Waiting for a buyer",
    "matched": "A buyer is paying you",
    "delivering": "Payment proved. Releasing USDC to the buyer",
    "delivered": "Sold",
    "returned": "Cancelled. Unsold USDC returned",
  },
  /** An order with a part sold and no buyer on the rest. */
  partlySold: "Partly sold. Waiting for a buyer for the rest",
  fiat: "{amount} {currency}",
} as const
