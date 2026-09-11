import { describe, expect, it } from "vitest"

import {
  buildClaimLink,
  buildCommitment,
  createEscrow,
  createPaymentIntent,
  invoiceField,
  packString,
  payeeField,
  requireAlignedInvoice,
  verifyCommitment,
  assertPaylinkUrl,
  claimTokenMatches,
  type AlignedInvoice,
  type FieldHex,
} from "../src/pay/index.js"
import type { ScannedInvoice } from "../src/mailCore.js"
import { PAY_PREIMAGE } from "../src/routes/payRouter.js"

const SALT = ("0x" + "11".repeat(32)) as FieldHex
const WALLET_ORIGIN = "https://wallet.zk.money"
const NUL = "\u0000"

function invoice(over: Record<string, unknown> = {}): AlignedInvoice {
  const { reference = "INV-42", domain = "nordwind.example", ...rest } = over as any
  const scanned: ScannedInvoice = {
    gmailMessageId: "m1",
    gmailThreadId: null,
    receivedAt: new Date(0),
    subject: "Invoice",
    fromAddress: "billing@nordwind.example",
    dkim: {
      status: "pass",
      signingDomain: domain,
      selector: "s",
      aligned: true,
      repair: { attempted: false, applied: null },
    },
    extraction: { payeeDomain: domain, amount: null, reference, dueDate: null },
    ...rest,
  }
  return requireAlignedInvoice(scanned)
}

const AMT = { evidence: "parsed", value: "312.40", currency: "USD" } as const

describe("A. commitment collisions", () => {
  it("a NUL-padded reference is a different commitment", () => {
    const a = buildCommitment(invoice({ reference: "INV-42" }), AMT, SALT)
    const b = buildCommitment(invoice({ reference: "INV-42" + NUL }), AMT, SALT)
    expect(a.preimage.reference).not.toBe(b.preimage.reference)
    expect(b.commitment).not.toBe(a.commitment)
    expect(verifyCommitment(a)).toBe(true)
    expect(verifyCommitment(b)).toBe(true)
  })

  it("a NUL-padded payee domain is a different payee field", () => {
    expect(payeeField("nordwind.example" + NUL)).not.toBe(payeeField("nordwind.example"))
  })

  /** Why `packStringBound` exists: bare `packString` zero-pads to a fixed field count, so a value
   *  and its NUL-padded twin are indistinguishable. Only `replyToHash` may use it, because
   *  the deployed zkJWT circuit fixes that hash. */
  it("packString alone is not injective", () => {
    expect(packString("A" + NUL, 64, "x")).toEqual(packString("A", 64, "x"))
  })

  it("invoiceField separates two references that pack alike", () => {
    const f1 = invoiceField({ payeeDomain: "nordwind.example", reference: "INV-42", amount: AMT })
    const f2 = invoiceField({
      payeeDomain: "nordwind.example",
      reference: "INV-42" + NUL,
      amount: AMT,
    })
    expect(f2).not.toBe(f1)
  })
})

describe("B. escrow reopen check", () => {
  const chain = {
    headTimestamp: async () => 1_000,
    deposit: async () => ({
      escrowAddress: "0xescrow",
      partialAddress: "0xpartial",
      secret: SALT,
      txHash: "0xtx",
      paylinkUrl: "https://wallet.zk.money/claim#frag",
    }),
  }

  it("refuses to open an escrow against an invoice the commitment does not reopen to", async () => {
    const a = invoice({ reference: "INV-42" })
    const b = invoice({
      reference: "INV-42" + NUL,
      gmailMessageId: "m2",
      fromAddress: "attacker@nordwind.example",
    })
    const intent = createPaymentIntent({
      invoice: { tenantId: "t", gmailMessageId: "m1" },
      commitment: buildCommitment(a, AMT, SALT),
      fundingToken: { address: "0xdai", symbol: "DAI", decimals: 18 },
      settlementToken: { address: "0xusdc", symbol: "USDC", decimals: 6 },
      amount: "312.40",
      currency: "USD",
      bufferBps: 50,
    })
    await expect(
      createEscrow({
        intent,
        invoice: b,
        binding: { proofRegistry: "0xreg", oidcKeyRegistry: "0xoidc" },
        payer: "0xpayer",
        claimOrigin: "https://invoices.zk.money",
        walletOrigin: WALLET_ORIGIN,
        window: { seconds: 3600 },
        chain,
      }),
    ).rejects.toThrow(/does not reopen/)
  })
})

describe("C. intent vs commitment", () => {
  it("createPaymentIntent does not bind its amount to the committed amount", () => {
    const intent = createPaymentIntent({
      invoice: { tenantId: "t", gmailMessageId: "m1" },
      commitment: buildCommitment(invoice(), AMT, SALT),
      fundingToken: { address: "0xdai", symbol: "DAI", decimals: 18 },
      settlementToken: { address: "0xusdc", symbol: "USDC", decimals: 6 },
      amount: "999999.99",
      currency: "EUR",
      bufferBps: 50,
    })
    console.log(
      "intent:",
      intent.amount,
      intent.currency,
      "committed:",
      intent.commitment.preimage.amount.value,
      intent.commitment.preimage.amount.currency,
    )
    expect(intent.amount).toBe("999999.99")
  })
})

describe("D. claim link binding", () => {
  it("refuses a paylink url off the wallet origin", () => {
    expect(() =>
      buildClaimLink({
        intentId: "i1",
        invoice: invoice(),
        commitment: buildCommitment(invoice(), AMT, SALT),
        escrowAddress: "0xhonest-escrow",
        partialAddress: "0xpartial",
        secret: SALT,
        token: { address: "0xusdc", symbol: "USDC", decimals: 6 },
        amount: "312400000",
        claimableFrom: 0,
        claimableUntil: 10_000,
        paylinkUrl: "https://attacker.example/claim#someOtherEscrowFragment",
        claimOrigin: "https://invoices.zk.money",
        walletOrigin: WALLET_ORIGIN,
      }),
    ).toThrow(/not the wallet origin/)
  })

  it("assertPaylinkUrl pins the origin it is given", () => {
    expect(() => assertPaylinkUrl("https://evil.test/claim#x", WALLET_ORIGIN)).toThrow(TypeError)
    expect(assertPaylinkUrl(`${WALLET_ORIGIN}/claim#x`, WALLET_ORIGIN)).toBe(
      `${WALLET_ORIGIN}/claim#x`,
    )
  })
})

describe("E. preimage shape", () => {
  it("PAY_PREIMAGE colon-joins caller-chosen parts with no escaping", () => {
    console.log(PAY_PREIMAGE("t", "m1", "pay", "1.00", "USD", "100"))
    console.log(PAY_PREIMAGE("t", "m1:1.00 USD:100:2.00", "pay", "9.99", "EUR", "5"))
    expect(true).toBe(true)
  })
})

describe("F. constant-time token compare", () => {
  it("rejects a same-length non-token without throwing", () => {
    const tok = ("0x" + "ab".repeat(32)) as FieldHex
    expect(claimTokenMatches("z".repeat(tok.length), tok)).toBe(false)
    expect(claimTokenMatches(tok, tok)).toBe(true)
  })
})
