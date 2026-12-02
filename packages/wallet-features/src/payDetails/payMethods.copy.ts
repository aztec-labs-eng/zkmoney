/** The names of the ways a requester takes payment outside zk.money, as a payer reads them. */
export default {
  /** Each app's own name. */
  apps: {
    pix: "Pix",
    upi: "UPI",
    payid: "PayID",
    paynow: "PayNow",
    interac: "Interac",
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
  /** Each crypto network's name. */
  networks: {
    evm: "Ethereum",
    bitcoin: "Bitcoin",
    solana: "Solana",
  },
  /** Each bank detail's label. */
  bankFields: {
    iban: "IBAN",
    bic: "BIC",
    account: "Account number",
    bankCode: "Bank code",
    sortCode: "Sort code",
    routing: "Routing number",
    institution: "Institution number",
    transit: "Transit number",
    bsb: "BSB",
    ifsc: "IFSC",
    clabe: "CLABE",
    cbu: "CBU",
    branch: "Branch code",
    bankName: "Bank name",
    details: "Account details",
  },
} as const
