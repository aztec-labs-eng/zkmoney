export default {
  /** A bank account, by any of its formats. */
  bank: "Bank transfer",
  /** The same, inside a sentence: "by bank transfer". */
  bankInline: "bank transfer",
  /** The summary's end, past its third name. */
  andMore: "{names}, and more",
  /** A bank account on a list, with its country. */
  bankIn: "Bank transfer · {country}",
  apps: {
    pix: "Pix",
    upi: "UPI",
    payid: "PayID",
    paynow: "PayNow",
    interac: "Interac e-Transfer",
    zelle: "Zelle",
    venmo: "Venmo",
    cashapp: "Cash App",
    swish: "Swish",
    mobilepay: "MobilePay",
    vipps: "Vipps",
    blik: "BLIK",
    bizum: "Bizum",
    twint: "TWINT",
    paypal: "PayPal",
    wise: "Wise",
    revolut: "Revolut",
  },
  networks: {
    evm: "Ethereum",
    bitcoin: "Bitcoin",
    solana: "Solana",
  },
} as const
