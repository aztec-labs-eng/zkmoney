/**
 * What the service refuses before it sends anything.
 *
 * Every check here is one `paylink_invoice/src/settle.nr` repeats in circuit against the same
 * numbers. Failing early costs a request; failing late costs a transaction that cannot be mined.
 */

import { describe, expect, it } from "vitest"

import { INVOICE_SWAP_RELAYER_TIP } from "@obsidion/core/constants"
import { invoiceFunded } from "@obsidion/sdk"
import {
  assertPayoutMatches,
  fundedAmount,
  InvoicePayRefused,
  minorUnits,
  packCurrency,
  SOURCE_PLACES,
  type PayoutProofBody,
} from "../src/pay/invoiceEscrowPay.js"
import type { DepositInstruction } from "../src/pay/payout.js"

const IBAN_HASH = "0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945"
/** 313.76 at the token's eighteen places. */
const SOURCE = 313_760_000_000_000_000_000n
const TIP = 100_000_000_000_000_000n

const deposit: DepositInstruction = {
  transferId: "tr_1",
  chain: "ethereum",
  currency: "usdc",
  amount: "313.76",
  invoiced: { amount: "287.85", currency: "eur" },
  toAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  payout: {
    externalAccountId: "ext_1",
    accountName: "Nordwind GmbH",
    account: "DE89370400440532013000",
    matchLevel: "match",
  },
}

/** The two keys the escrow's address commits to. */
const DKIM_KEY = 0x2n
const BRIDGE_KEY = 0x1125n

const terms = {
  payer: "0x07",
  token: "0x08",
  payeeDomainHash: "0xabc",
  ibanHash: IBAN_HASH,
  invoiceMinor: 28785n,
  currency: packCurrency("eur"),
  intentId: "intent-nordwind",
  funded: invoiceFunded(SOURCE, { tip: TIP, cut: 0n }, INVOICE_SWAP_RELAYER_TIP),
  swapFactory: "0x1111111111111111111111111111111111111111",
  relayerTip: INVOICE_SWAP_RELAYER_TIP,
  dkimKeyHash: DKIM_KEY,
  bridgeKeyHash: BRIDGE_KEY,
}

/** `PayoutClaim` in proof order; only the fields the service reads carry values here. */
const payout = (over: Partial<Record<number, bigint>> = {}): PayoutProofBody => {
  const fields = Array.from({ length: 13 }, () => 0n)
  fields[0] = BRIDGE_KEY
  fields[1] = BigInt(IBAN_HASH)
  fields[7] = 0x1fc858n
  fields[8] = 28785n
  fields[9] = packCurrency("eur")
  fields[10] = SOURCE
  for (const [at, value] of Object.entries(over)) fields[Number(at)] = value!
  return {
    publicInputs: fields.map((f) => `0x${f.toString(16)}`),
    proofFields: [],
    vk: { fields: [], hash: "0x0" },
  }
}

describe("what the escrow is funded with", () => {
  it("is Bridge's source amount plus what L1 takes on the way", () => {
    const swapInput = invoiceFunded(SOURCE, { tip: 0n, cut: 0n }, 0n)
    expect(swapInput).toBeGreaterThan(SOURCE)
    expect(fundedAmount({ deposit, deductions: { tip: TIP, cut: 0n } })).toBe(
      swapInput + TIP + INVOICE_SWAP_RELAYER_TIP,
    )
    expect(fundedAmount({ deposit, deductions: { tip: TIP, cut: 5n } })).toBe(
      swapInput + TIP + 5n + INVOICE_SWAP_RELAYER_TIP,
    )
  })

  it("reads the source amount at the token's places, not the payee's two", () => {
    expect(SOURCE_PLACES).toBe(18)
    expect(minorUnits("287.85")).toBe(28785n)
    expect(packCurrency("eur")).toBe(0x455552n)
  })
})

describe("holding the page's payout proof to the transfer", () => {
  it("passes the proof Bridge signed for this payment", () => {
    expect(() => assertPayoutMatches({ payout: payout(), terms, deposit })).not.toThrow()
  })

  it("refuses a proof of a payment to another account", () => {
    expect(() => assertPayoutMatches({ payout: payout({ 1: 0x1234n }), terms, deposit })).toThrow(
      /names another account/,
    )
  })

  it("refuses a proof of another figure", () => {
    expect(() => assertPayoutMatches({ payout: payout({ 8: 28786n }), terms, deposit })).toThrow(
      /names another figure/,
    )
  })

  it("refuses a proof in another currency", () => {
    expect(() =>
      assertPayoutMatches({ payout: payout({ 9: packCurrency("usd") }), terms, deposit }),
    ).toThrow(/another currency/)
  })

  it("refuses a proof whose source amount is not what the instruction asks for", () => {
    expect(() =>
      assertPayoutMatches({ payout: payout({ 10: SOURCE + 1n }), terms, deposit }),
    ).toThrow(/cannot fund this transfer/)
  })

  it("refuses a proof that is not this circuit's", () => {
    const short = payout()
    short.publicInputs = short.publicInputs.slice(0, 10)
    expect(() => assertPayoutMatches({ payout: short, terms, deposit })).toThrow(InvoicePayRefused)
  })
})
