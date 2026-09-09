/**
 * The intent, the exact-output quote and the claim link, against the same figma invoice: USD 287.85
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
  signingDomain: "figma.com",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }
const ETH: TokenRef = { address: "0xeth", symbol: "ETH", decimals: 18 }

function figma(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-figma-2025-08-08",
    gmailThreadId: "thread-figma",
    receivedAt: new Date("2025-08-08T10:04:00.000Z"),
    subject: "Receipt for subscription payment Aug 08, 2025",
    fromAddress: "Figma <billing@figma.com>",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "figma.com",
      amount: { value: "287.85", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "2025-08-08",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

function intent(bufferBps = 50) {
  const invoice = requireAlignedInvoice(figma())
  return createPaymentIntent({
    invoice: { tenantId: "tenant-1", gmailMessageId: invoice.gmailMessageId },
    commitment: buildCommitment(invoice, parsedAmount(figma().extraction.amount!)),
    fundingToken: ETH,
    settlementToken: USDC,
    amount: "287.85",
    currency: "USD",
    bufferBps,
  })
}

describe("base units", () => {
  it("converts an exact decimal without touching a float", () => {
    expect(toBaseUnits("287.85", 6)).toBe("287850000")
    expect(fromBaseUnits("287850000", 6)).toBe("287.85")
    expect(toBaseUnits("0.05", 6)).toBe("50000")
  })

  it("refuses to round a total the token cannot hold", () => {
    expect(() => toBaseUnits("287.855", 2)).toThrow(RangeError)
  })

  it("refuses a number", () => {
    expect(() => toBaseUnits(287.85 as unknown as string, 6)).toThrow(TypeError)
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
    expect(quote.exactOutput).toBe("287850000")
    expect(fromBaseUnits(quote.exactOutput, USDC.decimals)).toBe("287.85")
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
    // 281.10 against a 287.85 bill is an unpaid invoice with a balance.
    expect(settlesInvoice({ ...quote, exactOutput: "281100000" }, payment)).toBe(false)
    expect(settlesInvoice({ ...quote, intentId: "someone-else" }, payment)).toBe(false)
  })
})

describe("claim link", () => {
  const commitment = buildCommitment(
    requireAlignedInvoice(figma()),
    parsedAmount(figma().extraction.amount!),
  )

  const linkInput = (over: Partial<ClaimLinkInput> = {}): ClaimLinkInput => ({
    intentId: "intent-1",
    invoice: requireAlignedInvoice(figma()),
    commitment,
    escrowAddress: "0xescrow",
    partialAddress: "0xpartial",
    secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
    token: USDC,
    amount: "287850000",
    claimableFrom: 1_754_649_840,
    claimableUntil: 1_757_241_840,
    paylinkUrl: "https://paylink.zk.money/claim#abc",
    claimOrigin: "https://invoices.zk.money",
    walletOrigin: WALLET_ORIGIN,
    ...over,
  })

  it("locks to the address the invoice was sent from", () => {
    const link = buildClaimLink(linkInput())
    expect(link.replyTo).toBe("billing@figma.com")
    expect(link.payeeLock).toBe(commitment.payee)
    expect(link.commitment).toBe(commitment.commitment)
  })

  // The escrow locks to the domain, not the mailbox: whoever sent the invoice may have left
  // before it is paid, and the DKIM key belongs to the domain either way.
  it("locks to the payee domain the commitment already hashed", () => {
    const link = buildClaimLink(linkInput())
    expect(link.payeeLock).toBe(toFieldHex(payeeField("figma.com")))
    expect(link.payeeDomain).toBe("figma.com")
  })

  it("refuses a From address outside the verified payee domain", () => {
    const spoofed = figma({ fromAddress: "billing@figma.com.evil.example" })
    expect(() => buildClaimLink(linkInput({ invoice: requireAlignedInvoice(spoofed) }))).toThrow(
      TypeError,
    )
  })

  it("refuses an empty claim window", () => {
    expect(() => buildClaimLink(linkInput({ claimableUntil: 1_754_649_840 }))).toThrow(RangeError)
  })
})
