/**
 * The intent, the exact-output quote and the claim link, against the same nordwind invoice: USD 312.40
 * settled in a 6-decimal stablecoin, funded from an 18-decimal token.
 */

import { describe, expect, it } from "vitest"
const WALLET_ORIGIN = "https://paylink.zk.money"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"
import {
  advance,
  buildClaimLink,
  buildCommitment,
  buildSettlementQuote,
  canTransition,
  payeeField,
  toFieldHex,
  createPaymentIntent,
  fromBaseUnits,
  isExpired,
  isTerminal,
  maxInputFor,
  parsedAmount,
  PaymentTransitionError,
  requireAlignedInvoice,
  settlesInvoice,
  type ClaimLinkInput,
  toBaseUnits,
  type TokenRef,
} from "../src/pay/index.js"

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }
const ETH: TokenRef = { address: "0xeth", symbol: "ETH", decimals: 18 }

function nordwind(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-nordwind-0142",
    gmailThreadId: "thread-nordwind",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "Nordwind <billing@nordwind.example>",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "nordwind.example",
      amount: { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "NW-2026-0142",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

function intent(bufferBps = 50) {
  const invoice = requireAlignedInvoice(nordwind())
  return createPaymentIntent({
    invoice: { tenantId: "tenant-1", gmailMessageId: invoice.gmailMessageId },
    commitment: buildCommitment(invoice, parsedAmount(nordwind().extraction.amount!)),
    fundingToken: ETH,
    settlementToken: USDC,
    amount: "312.40",
    currency: "USD",
    bufferBps,
  })
}

describe("base units", () => {
  it("converts an exact decimal without touching a float", () => {
    expect(toBaseUnits("418.37", 6)).toBe("418370000")
    expect(fromBaseUnits("418370000", 6)).toBe("418.37")
    expect(toBaseUnits("0.05", 6)).toBe("50000")
  })

  it("refuses to round a total the token cannot hold", () => {
    expect(() => toBaseUnits("418.375", 2)).toThrow(RangeError)
  })

  it("refuses a number", () => {
    expect(() => toBaseUnits(418.37 as unknown as string, 6)).toThrow(TypeError)
  })
})

describe("payment state", () => {
  it("runs intended -> escrowed -> claimed", () => {
    const escrowed = advance(intent(), "escrowed")
    expect(escrowed.state).toBe("escrowed")
    expect(advance(escrowed, "claimed").state).toBe("claimed")
  })

  it("refunds out of escrow and never out of a terminal state", () => {
    expect(canTransition("escrowed", "refunded")).toBe(true)
    expect(canTransition("intended", "claimed")).toBe(false)
    expect(isTerminal("claimed")).toBe(true)
    expect(() => advance(advance(intent(), "failed"), "escrowed")).toThrow(PaymentTransitionError)
  })
})

describe("settlement quote", () => {
  const priced = () => {
    const payment = intent(50)
    return {
      payment,
      quote: buildSettlementQuote({
        intent: payment,
        quotedInput: "100000000000000000",
        refundTo: "0xpayer",
        quotedAt: 1_754_649_840,
        deadline: 1_754_650_140,
      }),
    }
  }

  it("pays the invoiced total exactly and caps the input", () => {
    const { quote } = priced()
    expect(quote.exactOutput).toBe("312400000")
    expect(fromBaseUnits(quote.exactOutput, USDC.decimals)).toBe("312.4")
    expect(quote.maxInput).toBe("100500000000000000")
    expect(quote.refundTo).toBe("0xpayer")
  })

  it("rounds the cap up, never down", () => {
    expect(maxInputFor("1", 50)).toBe("2")
    expect(maxInputFor("10000", 1)).toBe("10001")
  })

  it("expires", () => {
    const { quote } = priced()
    expect(isExpired(quote, 1_754_650_139)).toBe(false)
    expect(isExpired(quote, 1_754_650_140)).toBe(true)
  })

  it("settles its own invoice and nothing short of it", () => {
    const { payment, quote } = priced()
    expect(settlesInvoice(quote, payment)).toBe(true)
    // 281.10 against a 312.40 bill is an unpaid invoice with a balance.
    expect(settlesInvoice({ ...quote, exactOutput: "281100000" }, payment)).toBe(false)
    expect(settlesInvoice({ ...quote, intentId: "someone-else" }, payment)).toBe(false)
  })
})

describe("claim link", () => {
  const commitment = buildCommitment(
    requireAlignedInvoice(nordwind()),
    parsedAmount(nordwind().extraction.amount!),
  )

  const linkInput = (over: Partial<ClaimLinkInput> = {}): ClaimLinkInput => ({
    intentId: "intent-1",
    invoice: requireAlignedInvoice(nordwind()),
    commitment,
    escrowAddress: "0xescrow",
    partialAddress: "0xpartial",
    secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
    token: USDC,
    amount: "312400000",
    claimableFrom: 1_754_649_840,
    claimableUntil: 1_757_241_840,
    paylinkUrl: "https://paylink.zk.money/claim#abc",
    claimOrigin: "https://invoices.zk.money",
    walletOrigin: WALLET_ORIGIN,
    ...over,
  })

  it("locks to the address the invoice was sent from", () => {
    const link = buildClaimLink(linkInput())
    expect(link.replyTo).toBe("billing@nordwind.example")
    expect(link.payeeLock).toBe(commitment.payee)
    expect(link.commitment).toBe(commitment.commitment)
  })

  // The escrow locks to the domain, not the mailbox: whoever sent the invoice may have left
  // before it is paid, and the DKIM key belongs to the domain either way.
  it("locks to the payee domain the commitment already hashed", () => {
    const link = buildClaimLink(linkInput())
    expect(link.payeeLock).toBe(toFieldHex(payeeField("nordwind.example")))
    expect(link.payeeDomain).toBe("nordwind.example")
  })

  it("refuses a From address outside the verified payee domain", () => {
    const spoofed = nordwind({ fromAddress: "billing@nordwind.example.evil.example" })
    expect(() => buildClaimLink(linkInput({ invoice: requireAlignedInvoice(spoofed) }))).toThrow(
      TypeError,
    )
  })

  it("refuses an empty claim window", () => {
    expect(() => buildClaimLink(linkInput({ claimableUntil: 1_754_649_840 }))).toThrow(RangeError)
  })
})
