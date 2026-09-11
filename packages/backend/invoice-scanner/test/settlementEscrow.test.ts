/**
 * The terms encoding against the Solidity side's pinned vector
 * (`packages/contracts/l1/test/SettlementEscrowTerms.t.sol`): the same eight words, the same hash.
 */
import { describe, expect, it } from "vitest"
import { decodeFunctionData, parseAbi, type Hex } from "viem"

import {
  SettlementEscrowFactory,
  encodeTerms,
  exactOutputOf,
  settlementTermsFor,
  termsHash,
  type SettlementTerms,
} from "../src/pay/settlementEscrow.js"
import {
  FundingRefused,
  buildCommitment,
  createPaymentIntent,
  parsedAmount,
  alignedInvoice,
  type DepositInstruction,
} from "../src/pay/index.js"
import type { DkimVerdict } from "../src/mailCore.js"

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const
const PAYEE = "0x1111111111111111111111111111111111111111" as const
const PAYER = "0x2222222222222222222222222222222222222222" as const

/** `SettlementEscrowTermsTest._vector()`, and `TERMS_HASH` beside it. */
const VECTOR: SettlementTerms = {
  payee: PAYEE,
  outputToken: USDC,
  exactOutput: 312_400_000n,
  maxInput: 315_524_000_000_000_000_000n,
  refundTo: PAYER,
  deadline: 1_800_000_000n,
  relayerTip: 0n,
  commitment: "0x06514bd597e232d739a7790fbd2aaa56a7b981c413074e6fd0a4f5264cf169e6",
}
const TERMS_HASH = "0x335e2ef77244df7a4e79f31b53b8575b0ad707a1419a622ef56e49b7bb374193"

const word = (hex: string) => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0")

describe("terms encoding", () => {
  it("is abi.encode(Terms): eight static words, hashing to the Solidity test's constant", () => {
    const encoded = encodeTerms(VECTOR)
    expect((encoded.length - 2) / 2).toBe(256)
    expect(encoded.slice(2)).toBe(
      [
        word(PAYEE),
        word(USDC),
        312_400_000n.toString(16).padStart(64, "0"),
        315_524_000_000_000_000_000n.toString(16).padStart(64, "0"),
        word(PAYER),
        1_800_000_000n.toString(16).padStart(64, "0"),
        "0".repeat(64),
        word(VECTOR.commitment),
      ].join(""),
    )
    expect(termsHash(VECTOR)).toBe(TERMS_HASH)
  })

  it("moves the address with every term", () => {
    const base = termsHash(VECTOR)
    for (const change of [
      { payee: PAYER },
      { exactOutput: 312_400_001n },
      { maxInput: VECTOR.maxInput + 1n },
      { refundTo: PAYEE },
      { deadline: VECTOR.deadline + 1n },
      { relayerTip: 1n },
      { commitment: `0x${"07".repeat(32)}` as Hex },
    ]) {
      expect(termsHash({ ...VECTOR, ...change })).not.toBe(base)
    }
  })

  it("settle and refund calldata carry the terms the factory decodes", () => {
    const factory = new SettlementEscrowFactory({} as never, `0x${"fa".repeat(20)}`)
    const abi = parseAbi([
      "struct Terms { address payee; address outputToken; uint256 exactOutput; uint256 maxInput; address refundTo; uint64 deadline; uint256 relayerTip; bytes32 commitment; }",
      "function settle(Terms terms) returns (address)",
      "function refund(Terms terms) returns (address)",
    ])
    const settle = decodeFunctionData({ abi, data: factory.settleCalldata(VECTOR) })
    expect(settle.functionName).toBe("settle")
    expect(settle.args[0]).toEqual(VECTOR)
    const refund = decodeFunctionData({ abi, data: factory.refundCalldata(VECTOR) })
    expect(refund.functionName).toBe("refund")
  })
})

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

function intent() {
  const parsed = { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 }
  const invoice = alignedInvoice({
    gmailMessageId: "msg-nordwind-0142",
    gmailThreadId: "thread",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "Nordwind <billing@nordwind.example>",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "nordwind.example",
      amount: parsed,
      reference: "NW-2026-0142",
      dueDate: null,
      payout: null,
    },
  })!
  const dai = { address: "0xdai", symbol: "DAI", decimals: 18 }
  return createPaymentIntent({
    invoice: { tenantId: "t", gmailMessageId: "msg-nordwind-0142" },
    commitment: buildCommitment(invoice, parsedAmount(parsed)),
    fundingToken: dai,
    settlementToken: { address: "0xusdc", symbol: "USDC", decimals: 6 },
    amount: "312.40",
    currency: "USD",
    bufferBps: 100,
  })
}

const deposit: DepositInstruction = {
  transferId: "tr_1",
  chain: "ethereum",
  currency: "usdc",
  amount: "312.40",
  invoiced: { amount: "312.40", currency: "USD" },
  toAddress: PAYEE,
  payout: {
    externalAccountId: "ext_1",
    accountName: "Nordwind GmbH",
    account: "DE89370400440532013000",
    matchLevel: "match",
  },
}

describe("terms for a bank payout", () => {
  it("pays Bridge's address exactly Bridge's source amount, keyed by the intent's commitment", () => {
    const i = intent()
    const terms = settlementTermsFor({
      intent: i,
      deposit,
      outputToken: { address: USDC, decimals: 6 },
      refundTo: PAYER,
      maxInput: 315_524_000_000_000_000_000n,
      deadline: 1_800_000_000,
    })
    expect(terms).toEqual({
      payee: PAYEE,
      outputToken: USDC,
      exactOutput: 312_400_000n,
      maxInput: 315_524_000_000_000_000_000n,
      refundTo: PAYER,
      deadline: 1_800_000_000n,
      relayerTip: 0n,
      commitment: i.commitment.commitment,
    })
    expect(exactOutputOf(i, 6)).toBe(312_400_000n)
  })

  it("refuses a source amount the output token cannot carry, and a memo", () => {
    const base = {
      intent: intent(),
      outputToken: { address: USDC, decimals: 6 },
      refundTo: PAYER,
      maxInput: 1n,
      deadline: 1,
    }
    expect(() =>
      settlementTermsFor({ ...base, deposit: { ...deposit, amount: "312.4000001" } }),
    ).toThrow(FundingRefused)
    expect(() => settlementTermsFor({ ...base, deposit: { ...deposit, memo: "m" } })).toThrow(
      FundingRefused,
    )
  })
})
