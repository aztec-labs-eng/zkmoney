/**
 * Escrow creation, against the invoice this lane exists to pay: nordwind.example, DKIM pass with `d=`
 * aligned to the From domain, USD 312.40 PARSED and not proven, settled in a 6-decimal stablecoin.
 *
 * The pinned values are the shipped ones. `payeeLock` is the sdk's own
 * `poseidon2HashPackedString(email, 64)`, and the commitment is the vector the commitment suite
 * pins, so an escrow built here and a claim built by the wallet agree by construction.
 */

import { describe, expect, it, vi } from "vitest"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"
import {
  buildCommitment,
  buildSettlementQuote,
  createEscrow,
  createPaymentIntent,
  ESCROW_DEPOSIT_ARGS,
  EscrowChainUnavailableError,
  EscrowLinkError,
  EscrowMismatchError,
  escrowDepositArgs,
  noAmount,
  parsedAmount,
  PaymentTransitionError,
  provenAmount,
  requireAlignedInvoice,
  type EscrowBinding,
  type EscrowChain,
  type EscrowDeposit,
  type EscrowRequest,
  type PaymentIntent,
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

const SALT = "0x0000000000000000000000000000000000000000000000000000000000000007" as const
const PAYER = "0xpayer"
const CLAIM_ORIGIN = "https://invoices.zk.money"
const PAYLINK_URL = "https://paylink.zk.money/claim#fragment"
const WALLET_ORIGIN = "https://paylink.zk.money"

/** The commitment vector for this invoice, USD 312.40 parsed, at the salt above. */
const COMMITMENT = "0x0e535c604979308b98ec13b029dc5354fc8e2acfeefc9069da1dbaa3d47d9fbe"
/** poseidon2 over "billing@nordwind.example" packed at 64 bytes — the sdk's hash of the same address. */
/** The commitment's own payee field: `H("eip/payee", "nordwind.example")`. What a claim proof reproduces. */
const PAYEE_LOCK = "0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0"

const BINDING: EscrowBinding = {
  proofRegistry: "0xregistry",
  oidcKeyRegistry: "0xoidc",
}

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

function intent(over: Partial<ScannedInvoice> = {}): PaymentIntent {
  const invoice = requireAlignedInvoice(nordwind(over))
  return createPaymentIntent({
    id: "intent-nordwind",
    invoice: { tenantId: "acme", gmailMessageId: invoice.gmailMessageId },
    commitment: buildCommitment(invoice, parsedAmount(invoice.extraction.amount!), SALT),
    fundingToken: ETH,
    settlementToken: USDC,
    amount: "312.40",
    currency: "USD",
    bufferBps: 50,
  })
}

function request(over: Partial<EscrowRequest> = {}): EscrowRequest {
  return {
    intent: intent(),
    invoice: requireAlignedInvoice(nordwind()),
    binding: BINDING,
    payer: PAYER,
    claimOrigin: CLAIM_ORIGIN,
    walletOrigin: WALLET_ORIGIN,
    window: { fromClaimable: 0, untilClaimable: 1_760_000_000 },
    ...over,
  }
}

/** A chain that records the call and answers with what a real deposit returns. */
function fakeChain(head = 1_700_000_000): EscrowChain & { calls: EscrowDeposit[] } {
  const calls: EscrowDeposit[] = []
  return {
    calls,
    headTimestamp: async () => head,
    deposit: async (deposit) => {
      calls.push(deposit)
      return {
        escrowAddress: "0xescrow",
        partialAddress: "0xpartial",
        secret: "0x00000000000000000000000000000000000000000000000000000000000000ff",
        txHash: "0xdeadbeef",
        paylinkUrl: PAYLINK_URL,
      }
    },
  }
}

/** Every rejection path must throw before it builds; the chain proves it was never reached. */
async function refuses(over: Partial<EscrowRequest>, error: unknown) {
  const chain = fakeChain()
  await expect(createEscrow(request({ chain, ...over }))).rejects.toThrow(error as never)
  expect(chain.calls).toHaveLength(0)
}

describe("escrow deposit", () => {
  it("builds PaylinkEmail.deposit in the contract's argument order", async () => {
    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain }))

    expect(deposit.contract).toBe("paylinkEmail")
    expect(escrowDepositArgs(deposit)).toEqual([
      "312400000",
      "0xregistry",
      "0xoidc",
      PAYEE_LOCK,
      0,
      1_760_000_000,
      "0xusdc",
      PAYER,
    ])
    expect(ESCROW_DEPOSIT_ARGS).toHaveLength(escrowDepositArgs(deposit).length)
  })

  it("escrows the invoiced total exactly, in the settlement token", async () => {
    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain }))

    expect(deposit.amount).toBe("312400000")
    expect(deposit.tokenAddress).toBe(USDC.address)
    expect(deposit.tokenAddress).not.toBe(ETH.address)
  })

  it("locks the escrow to the payee field the commitment carries", async () => {
    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain }))

    expect(deposit.emailHash).toBe(PAYEE_LOCK)
  })

  it("carries the invoice commitment and its evidence tier, never a proven one", async () => {
    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain }))

    expect(deposit.commitment).toBe(COMMITMENT)
    expect(deposit.evidence).toBe("parsed")
  })

  it("escrows a proven figure under a different commitment than the same digits parsed", async () => {
    const invoice = requireAlignedInvoice(nordwind())
    const proven = createPaymentIntent({
      id: "intent-nordwind-proven",
      invoice: { tenantId: "acme", gmailMessageId: invoice.gmailMessageId },
      commitment: buildCommitment(
        invoice,
        provenAmount({ value: "312.40", currency: "USD", proofReference: "proof-1" }),
        SALT,
      ),
      fundingToken: ETH,
      settlementToken: USDC,
      amount: "312.40",
      currency: "USD",
      bufferBps: 50,
    })

    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain, intent: proven }))

    expect(deposit.evidence).toBe("proven")
    expect(deposit.commitment).not.toBe(COMMITMENT)
    expect(deposit.amount).toBe("312400000")
  })
})

describe("escrow submission", () => {
  it("sends exactly the built call and returns what the payee claims with", async () => {
    const chain = fakeChain()
    const escrow = await createEscrow(request({ chain }))

    expect(chain.calls).toEqual([escrow.deposit])
    expect(escrow.txHash).toBe("0xdeadbeef")
    expect(escrow.link).toMatchObject({
      intentId: "intent-nordwind",
      escrowAddress: "0xescrow",
      partialAddress: "0xpartial",
      replyTo: "billing@nordwind.example",
      payeeLock: PAYEE_LOCK,
      commitment: COMMITMENT,
      amount: "312400000",
      claimableFrom: 0,
      claimableUntil: 1_760_000_000,
      walletUrl: PAYLINK_URL,
    })
    expect(escrow.link.url).toBe(`${CLAIM_ORIGIN}/claim/intent-nordwind#${escrow.link.claimToken}`)
  })

  it("advances the intent to escrowed only after the deposit is in", async () => {
    const chain = fakeChain()
    const before = intent()
    const escrow = await createEscrow(request({ chain, intent: before }))

    expect(before.state).toBe("intended")
    expect(escrow.intent.state).toBe("escrowed")
    expect(escrow.intent.commitment).toBe(before.commitment)
  })

  it("closes the claim window on the L2 clock, not the wall clock", async () => {
    const chain = fakeChain(1_700_000_000)
    const { deposit } = await createEscrow(request({ chain, window: { seconds: 604_800 } }))

    expect(deposit.fromClaimable).toBe(0)
    expect(deposit.untilClaimable).toBe(1_700_604_800)
  })

  it("names the funded escrow when the claim link cannot be built", async () => {
    const chain = fakeChain()
    const error = await createEscrow(request({ chain, claimOrigin: "not-a-url" })).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(EscrowLinkError)
    expect((error as EscrowLinkError).result.escrowAddress).toBe("0xescrow")
    expect((error as Error).message).toContain("0xdeadbeef")
    expect(chain.calls).toHaveLength(1)
  })

  it("does not fund an intent that cannot reach escrowed", async () => {
    const chain = fakeChain()
    const escrowed = { ...intent(), state: "escrowed" as const }

    await expect(createEscrow(request({ chain, intent: escrowed }))).rejects.toThrow(
      PaymentTransitionError,
    )
    expect(chain.calls).toHaveLength(0)
  })
})

describe("no chain", () => {
  it("throws with the complete call attached", async () => {
    const error = await createEscrow(request()).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(EscrowChainUnavailableError)
    const { deposit } = error as EscrowChainUnavailableError
    expect(escrowDepositArgs(deposit!)).toEqual([
      "312400000",
      "0xregistry",
      "0xoidc",
      PAYEE_LOCK,
      0,
      1_760_000_000,
      "0xusdc",
      PAYER,
    ])
    expect((error as Error).message).toContain("paylinkEmail.deposit(")
  })

  it("cannot pin a head-relative window without a node", async () => {
    const error = await createEscrow(request({ window: { seconds: 604_800 } })).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(EscrowChainUnavailableError)
    expect((error as EscrowChainUnavailableError).deposit).toBeNull()
    expect((error as Error).message).toContain("L2 clock")
  })
})

describe("escrow refusals", () => {
  it("refuses a commitment that does not verify", async () => {
    const edited = intent()
    const tampered: PaymentIntent = {
      ...edited,
      commitment: {
        ...edited.commitment,
        preimage: { ...edited.commitment.preimage, reference: "2025-09-09" },
      },
    }

    await refuses({ intent: tampered }, EscrowMismatchError)
  })

  it("refuses a commitment that reopens to a different invoice", async () => {
    const other = requireAlignedInvoice(
      nordwind({ extraction: { ...nordwind().extraction, reference: "2025-09-09" } }),
    )
    const mismatched: PaymentIntent = {
      ...intent(),
      commitment: buildCommitment(
        other,
        parsedAmount({ value: "312.40", currency: "USD", margin: 3.1, candidates: 5 }),
        SALT,
      ),
    }

    await refuses({ intent: mismatched }, /does not reopen to invoice/)
  })

  it("refuses a commitment that names no figure", async () => {
    const invoice = requireAlignedInvoice(nordwind())
    const nameless: PaymentIntent = {
      ...intent(),
      commitment: buildCommitment(invoice, noAmount(), SALT),
    }

    await refuses({ intent: nameless }, /commits to no figure/)
  })

  it("refuses an intent whose total disagrees with what it committed to", async () => {
    const invoice = requireAlignedInvoice(nordwind())
    const drifted: PaymentIntent = {
      ...intent(),
      commitment: buildCommitment(
        invoice,
        parsedAmount({ value: "281.10", currency: "USD", margin: 3.1, candidates: 5 }),
        SALT,
      ),
    }

    await refuses({ intent: drifted }, /against a commitment to 281.10 USD/)
  })

  it("refuses a From address outside the verified payee domain", async () => {
    await refuses(
      {
        invoice: requireAlignedInvoice(
          nordwind({ fromAddress: "billing@nordwind.example.evil.test" }),
        ),
      },
      /outside the payee domain/,
    )
  })

  it("refuses an empty claim window", async () => {
    await refuses({ window: { fromClaimable: 100, untilClaimable: 100 } }, RangeError)
  })
})

describe("escrow against a settlement quote", () => {
  function quoteFor(over: Partial<Parameters<typeof buildSettlementQuote>[0]> = {}) {
    return buildSettlementQuote({
      intent: intent(),
      quotedInput: "100000000000000000",
      refundTo: PAYER,
      quotedAt: 1_700_000_000,
      deadline: 1_700_000_600,
      ...over,
    })
  }

  it("escrows the quote's exact output", async () => {
    const chain = fakeChain()
    const { deposit } = await createEscrow(request({ chain, quote: quoteFor() }))

    expect(deposit.amount).toBe("312400000")
  })

  it("refuses a quote for a different intent", async () => {
    const other = { ...intent(), id: "intent-other" }
    await refuses({ quote: quoteFor({ intent: other }) }, /does not settle/)
  })

  it("refuses a quote that refunds unspent input somewhere other than the payer", async () => {
    await refuses({ quote: quoteFor({ refundTo: "0xsomeone-else" }) }, /not to the payer/)
  })

  it("refuses a quote paying out a token the escrow does not hold", async () => {
    const quote = { ...quoteFor(), outputToken: ETH }
    await refuses({ quote }, /the escrow holds USDC/)
  })
})

describe("escrow never fabricates a proof", () => {
  it("does not touch the evidence tier when it submits", async () => {
    const chain = fakeChain()
    const spy = vi.spyOn(chain, "deposit")
    const { deposit } = await createEscrow(request({ chain }))

    expect(spy.mock.calls[0]![0].evidence).toBe("parsed")
    expect(deposit.evidence).toBe("parsed")
  })
})
