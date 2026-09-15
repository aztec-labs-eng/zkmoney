/**
 * The funding leg: the tenant's funds reach the address Bridge named, to the base unit, or nothing
 * moves. The chain is a fake at `FundingChain`; everything above it is the shipped code.
 */
import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { beforeEach, describe, expect, it } from "vitest"

import type { DkimVerdict } from "../src/mailCore.js"
import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  INTENT_PREIMAGE,
  PAY_PREIMAGE,
  SETTLE_PREIMAGE,
  createPayRouter,
  type FundedIntent,
  type FundingLedger,
  type PayMode,
  type PayRouterDeps,
} from "../src/routes/payRouter.js"
import type { InvoiceRow, Tenant } from "../src/store/PgInvoiceStore.js"
import {
  DeliveryTimeout,
  FundingRefused,
  assertFundable,
  canTransition,
  createPaymentIntent,
  fundDeposit,
  fundingBaseUnits,
  watchDelivery,
  buildCommitment,
  alignedInvoice,
  parsedAmount,
  payoutDestinationHash,
  toBaseUnits,
  type BridgeApi,
  type DepositInstruction,
  type FundingChain,
  type Transfer,
  type TokenRef,
} from "../src/pay/index.js"
import { minorUnits, packCurrency } from "../src/pay/invoiceEscrowPay.js"
import { withServer } from "./harness/withServer.js"
import { createPayoutTrail, type PayoutTrail } from "../app.js"

const TENANT = "tenant-spilsbury"
const MESSAGE = "msg-nordwind-0142"
const HEADER = CREDENTIAL_HEADERS[0]
const IBAN = "DE89370400440532013000"
const TO_ADDRESS = "0x1111111111111111111111111111111111111111"

/** The sandbox shape: one 18-decimal token standing for USDC on ethereum. */
const DAI: TokenRef = { address: "0xdai", symbol: "DAI", decimals: 18 }
const USDC6: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

function deposit(over: Partial<DepositInstruction> = {}): DepositInstruction {
  return {
    transferId: "tr_1",
    chain: "ethereum",
    currency: "usdc",
    amount: "341.12",
    invoiced: { amount: "312.40", currency: "EUR" },
    toAddress: TO_ADDRESS,
    payout: {
      externalAccountId: "ext_1",
      accountName: "Nordwind GmbH",
      account: IBAN,
      matchLevel: "match",
    },
    ...over,
  }
}

/** A chain that records what it was asked and releases when told to. */
function fakeChain(over: { token?: TokenRef; source?: FundingChain["source"] } = {}) {
  const state = {
    burns: [] as { recipient: string; amount: bigint }[],
    released: false,
    balance: 0n,
    polls: 0,
  }
  const chain: FundingChain = {
    source: over.source ?? { chain: "ethereum", currency: "usdc" },
    token: over.token ?? DAI,
    async withdraw({ recipient, amount }) {
      state.burns.push({ recipient, amount })
      // The portal's flat tip on top, the way the sandbox chain sizes it.
      return { txHash: "0xburn", withdrawalId: `0x${"ab".repeat(32)}`, burned: amount + 10n ** 17n }
    },
    async released() {
      state.polls++
      return state.released ? { released: true, l1TxHash: "0xrelease" } : { released: false }
    },
    async balanceOf() {
      return state.balance
    },
  }
  return { chain, state }
}

function intentFor(row: InvoiceRow, token = DAI) {
  const invoice = alignedInvoice({
    gmailMessageId: row.gmailMessageId,
    gmailThreadId: row.gmailThreadId,
    receivedAt: row.receivedAt,
    subject: row.subject,
    fromAddress: row.fromAddress,
    dkim: row.verification,
    extraction: {
      payeeDomain: row.payee.domain,
      amount: row.parsed,
      reference: row.reference,
      dueDate: row.dueDate,
      payout: row.payout,
    },
  })!
  const amount = parsedAmount(row.parsed!)
  return createPaymentIntent({
    invoice: { tenantId: TENANT, gmailMessageId: row.gmailMessageId },
    commitment: buildCommitment(invoice, amount),
    fundingToken: token,
    settlementToken: token,
    amount: row.parsed!.value,
    currency: row.parsed!.currency,
    bufferBps: 50,
  })
}

function nordwindRow(over: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    gmailMessageId: MESSAGE,
    gmailThreadId: "thread-nordwind",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "Nordwind <billing@nordwind.example>",
    payee: {
      domain: "nordwind.example",
      timesPaid: 3,
      firstPaidAt: new Date("2025-05-08T10:04:00.000Z"),
      lastPaidAt: new Date("2025-07-08T10:04:00.000Z"),
    },
    verification: ALIGNED_PASS,
    parsed: { value: "312.40", currency: "EUR", margin: 3.1, candidates: 5 },
    reference: "NW-2026-0142",
    dueDate: null,
    payout: {
      iban: { value: IBAN, countryAlpha3: "DEU" },
      accountName: "Nordwind GmbH",
      accountOwnerType: "business",
      address: {
        streetLine1: "Hafenstrasse 12",
        city: "Hamburg",
        postalCode: "20457",
        country: "DEU",
      },
    } as InvoiceRow["payout"],
    proven: null,
    proofJob: null,
    paymentState: "unpaid",
    paidTxReference: null,
    paidAt: null,
    provability: null,

    firstSeenAt: new Date("2026-02-14T10:05:00.000Z"),
    ...over,
  }
}

describe("the intent machine", () => {
  it("reaches funded only from escrowed, and funded still settles or refunds", () => {
    expect(canTransition("intended", "funded")).toBe(false)
    expect(canTransition("escrowed", "funded")).toBe(true)
    expect(canTransition("funded", "claimed")).toBe(true)
    expect(canTransition("funded", "refunded")).toBe(true)
    expect(canTransition("funded", "failed")).toBe(true)
    expect(canTransition("funded", "escrowed")).toBe(false)
  })
})

describe("sizing the leg", () => {
  it("turns Bridge's figure into base units and back without loss", () => {
    expect(fundingBaseUnits("341.12", DAI)).toBe(341_120_000_000_000_000_000n)
    expect(fundingBaseUnits("341.12", USDC6)).toBe(341_120_000n)
    expect(fundingBaseUnits("5.470000", USDC6)).toBe(5_470_000n)
    expect(fundingBaseUnits("1", USDC6)).toBe(1_000_000n)
  })

  it("refuses a figure with more places than the token holds rather than rounding", () => {
    expect(() => fundingBaseUnits("5.4712345", USDC6)).toThrow(FundingRefused)
    expect(() => fundingBaseUnits("0", USDC6)).toThrow(FundingRefused)
    expect(() => fundingBaseUnits("0.00", DAI)).toThrow(FundingRefused)
  })

  it("refuses a transfer the funding token cannot pay, before anything moves", () => {
    const { chain } = fakeChain()
    expect(() => assertFundable(deposit(), chain)).not.toThrow()
    expect(() => assertFundable(deposit({ chain: "base" }), chain)).toThrow(/another chain/)
    expect(() => assertFundable(deposit({ currency: "usdt" }), chain)).toThrow(/source token/)
    expect(() => assertFundable(deposit({ toAddress: "not-an-address" }), chain)).toThrow(
      /L1 address/,
    )
    expect(() => assertFundable(deposit({ memo: "12345" }), chain)).toThrow(/memo/)
    const { chain: dai18 } = fakeChain({ source: { chain: "ethereum", currency: "dai" } })
    expect(() => assertFundable(deposit(), dai18)).toThrow(FundingRefused)
  })
})

describe("funding a deposit", () => {
  it("burns exactly the source amount towards the deposit address and leaves the intent escrowed", async () => {
    const { chain, state } = fakeChain()
    const intent = intentFor(nordwindRow())
    const { intent: escrowed, record } = await fundDeposit({ intent, deposit: deposit(), chain })

    expect(state.burns).toEqual([{ recipient: TO_ADDRESS, amount: 341_120_000_000_000_000_000n }])
    expect(escrowed.state).toBe("escrowed")
    expect(record).toMatchObject({
      intentId: intent.id,
      transferId: "tr_1",
      toAddress: TO_ADDRESS,
      amount: "341.12",
      baseUnits: "341120000000000000000",
      l2TxHash: "0xburn",
      burned: "341220000000000000000",
      state: "burned",
      l1: null,
    })
  })

  it("moves nothing for an intent that cannot reach escrowed", async () => {
    const { chain, state } = fakeChain()
    const intent = { ...intentFor(nordwindRow()), state: "claimed" as const }
    await expect(fundDeposit({ intent, deposit: deposit(), chain })).rejects.toThrow(/cannot go/)
    expect(state.burns).toEqual([])
  })

  it("moves nothing for a figure the token cannot carry", async () => {
    const { chain, state } = fakeChain({ token: USDC6 })
    const intent = intentFor(nordwindRow(), USDC6)
    await expect(
      fundDeposit({ intent, deposit: deposit({ amount: "341.1234567" }), chain }),
    ).rejects.toThrow(FundingRefused)
    expect(state.burns).toEqual([])
  })
})

describe("watching L1", () => {
  it("reports delivered with the recipient's balance once the withdrawal is released", async () => {
    const { chain, state } = fakeChain()
    const intent = intentFor(nordwindRow())
    const { record } = await fundDeposit({ intent, deposit: deposit(), chain })
    setTimeout(() => {
      state.released = true
      state.balance = 341_120_000_000_000_000_000n
    }, 30)
    const delivered = await watchDelivery(chain, record, { pollMs: 10, timeoutMs: 5_000 })
    expect(delivered.state).toBe("delivered")
    expect(delivered.l1).toMatchObject({ txHash: "0xrelease", balance: "341120000000000000000" })
    expect(state.polls).toBeGreaterThan(1)
  })

  it("gives up loudly after the wait, leaving the burn on record", async () => {
    const { chain } = fakeChain()
    const intent = intentFor(nordwindRow())
    const { record } = await fundDeposit({ intent, deposit: deposit(), chain })
    await expect(watchDelivery(chain, record, { pollMs: 5, timeoutMs: 30 })).rejects.toThrow(
      DeliveryTimeout,
    )
  })
})

// ── The route ────────────────────────────────────────────────────────────────

class StubVerifier implements TenantCredentialVerifier {
  readonly kind = "bootstrap-key"
  claims(req: Request): boolean {
    return typeof req.header(HEADER) === "string"
  }
  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const [subject, presented] = (req.header(HEADER) ?? "").split(" ")
    if (presented !== clientDataHash.toString("hex")) throw new Error("signature mismatch")
    return { subject: subject ?? "" }
  }
}

const tenant: Tenant = {
  id: TENANT,
  mailbox: "ap@spilsbury.example",
  displayName: null,
  disabled: false,
}
const now = () => Math.floor(Date.now() / 1000)

function credential(preimage: string): string {
  return `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`
}

function transfer(over: Partial<Transfer> = {}): Transfer {
  return {
    id: "tr_1",
    state: "awaiting_funds",
    source: { amount: "341.12", currency: "usdc", payment_rail: "ethereum" },
    source_deposit_instructions: {
      payment_rail: "ethereum",
      amount: "341.12",
      currency: "usdc",
      to_address: TO_ADDRESS,
    },
    destination: {
      payment_rail: "sepa",
      currency: "eur",
      external_account_id: "ext_1",
      amount: "312.40",
    },
    ...over,
  }
}

/** Bridge answering a verified account and a transfer awaiting funds at `TO_ADDRESS`. */
function fakeBridge(over: Partial<Transfer> = {}): BridgeApi {
  const account = {
    id: "ext_1",
    currency: "eur",
    account_verification: {
      match_level: "match" as const,
      validated_account_owner_name: "Nordwind GmbH",
    },
  }
  return {
    createExternalAccount: async () => account,
    externalAccount: async () => account,
    externalAccounts: async () => [account],
    reactivateExternalAccount: async () => account,
    createTransfer: async () => transfer(over),
    transfer: async () => transfer(over),
  } as unknown as BridgeApi
}

function memoryLedger(): FundingLedger & { entries: Map<string, FundedIntent> } {
  const entries = new Map<string, FundedIntent>()
  return {
    entries,
    async put(entry) {
      entries.set(entry.intent.id, entry)
    },
    async get(_tenantId, intentId) {
      return entries.get(intentId) ?? null
    },
  }
}

let rows = new Map<string, InvoiceRow>()

function appWith(
  args: {
    chain?: FundingChain
    ledger?: FundingLedger
    transfer?: Partial<Transfer>
    trail?: PayoutTrail
    bridge?: BridgeApi
    invoicePay?: NonNullable<PayRouterDeps["escrow"]>["invoicePay"]
    /** The settle route answers only in test mode: the payer's wallet owns that path otherwise. */
    testMode?: boolean
  } = {},
) {
  const app = express()
  app.use(express.json())
  const funding =
    args.chain && args.ledger
      ? { chain: args.chain, ledger: args.ledger, watch: { pollMs: 5, timeoutMs: 500 } }
      : undefined
  const deps: PayRouterDeps = {
    store: { invoice: async (_tenantId, messageId) => rows.get(messageId) ?? null },
    gate: {
      testMode: args.testMode ?? false,
      verifiers: [new StubVerifier()],
      tenants: { tenantForCredential: async () => tenant },
    },
    tokens: { funding: DAI, settlement: { EUR: DAI, USD: DAI, GBP: DAI } },
    payer: "0xpayer",
    route: {
      quote: async () => ({
        quotedInput: "315000000000000000000",
        quotedAt: now() - 60,
        deadline: now() + 300,
      }),
    },
    escrow: {
      binding: { proofRegistry: "0xregistry", oidcKeyRegistry: "0xoidc" },
      claimOrigin: "https://invoices.zk.money",
      walletOrigin: "https://paylink.zk.money",
      windowSeconds: 2_592_000,
      chain: {
        headTimestamp: async () => now(),
        deposit: async () => {
          throw new Error("wallet route not under test")
        },
      },
      ...(args.invoicePay ? { invoicePay: args.invoicePay } : {}),
      // The settle route rebuilds the invoice's own proof; what it rebuilds is not under test here.
      witness: async () => ({
        now: now(),
        leafCount: 1,
        dkim: [],
        candidates: [],
        capsules: [],
        dkimKeyHash: 0x2n,
        signingDomain: "nordwind.example",
        bodyDigest: "",
      }),
    },
    payout: {
      config: { customerId: "cust_us", source: { chain: "ethereum", currency: "usdc" } },
      bridgeKeyHash: 0x1125n,
      transferFreshnessSeconds: 900,
      bridge: args.bridge ?? fakeBridge(args.transfer),
      suppliers: { supplier: async () => ({ fallback: {}, knownIbans: [] }) },
      remember: args.trail ? args.trail.remember : async () => {},
      ...(args.trail ? { deliveries: args.trail.deliveries } : {}),
      ...(funding ? { funding } : {}),
    },
  }
  app.use("/tenants", createPayRouter(deps))
  return app
}

async function pay(base: string, mode: PayMode, over: Record<string, unknown> = {}) {
  const body = {
    mode,
    invoiced: { value: "312.40", currency: "EUR" },
    ...(mode === "pay" ? { approvedMaxInput: "999000000000000000000" } : {}),
    ...over,
  }
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/pay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADER]: credential(
        PAY_PREIMAGE(
          TENANT,
          MESSAGE,
          mode,
          "312.40",
          "EUR",
          (body as { approvedMaxInput?: string }).approvedMaxInput ?? "",
        ),
      ),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as any }
}

async function intentView(base: string, intentId: string) {
  const res = await fetch(`${base}/tenants/${TENANT}/intents/${intentId}`, {
    headers: { [HEADER]: credential(INTENT_PREIMAGE(TENANT, intentId)) },
  })
  return { status: res.status, body: (await res.json()) as any }
}

describe("the bank route with a funding chain", () => {
  beforeEach(() => {
    rows = new Map([[MESSAGE, nordwindRow()]])
  })

  it("answers the burn as escrowed, then the poll route reports funded once L1 releases", async () => {
    const { chain, state } = fakeChain()
    const ledger = memoryLedger()
    await withServer(appWith({ chain, ledger }), async (base) => {
      const paid = await pay(base, "pay")
      expect(paid.status).toBe(200)
      expect(paid.body.route).toBe("bank")
      expect(paid.body.state).toBe("escrowed")
      expect(paid.body.deposit.toAddress).toBe(TO_ADDRESS)
      expect(paid.body.funding).toMatchObject({
        state: "burned",
        toAddress: TO_ADDRESS,
        amount: "341.12",
        baseUnits: "341120000000000000000",
        l2TxHash: "0xburn",
      })
      expect(state.burns).toEqual([{ recipient: TO_ADDRESS, amount: 341_120_000_000_000_000_000n }])

      const before = await intentView(base, paid.body.intentId)
      expect(before.status).toBe(200)
      expect(before.body).toMatchObject({ state: "escrowed", funding: { state: "burned" } })

      state.released = true
      state.balance = 341_120_000_000_000_000_000n
      let after = before
      for (let i = 0; i < 50 && after.body.state !== "funded"; i++) {
        await new Promise((r) => setTimeout(r, 10))
        after = await intentView(base, paid.body.intentId)
      }
      expect(after.body).toMatchObject({
        intentId: paid.body.intentId,
        state: "funded",
        route: "bank",
        deposit: { transferId: "tr_1" },
        funding: {
          state: "delivered",
          l1: { txHash: "0xrelease", balance: "341120000000000000000" },
        },
      })
    })
  })

  it("quotes without burning", async () => {
    const { chain, state } = fakeChain()
    await withServer(appWith({ chain, ledger: memoryLedger() }), async (base) => {
      const quoted = await pay(base, "quote")
      expect(quoted.status).toBe(200)
      expect(quoted.body.funding).toBeUndefined()
      expect(state.burns).toEqual([])
    })
  })

  it("refuses loudly, with the transfer to fund by hand, when the token cannot carry the figure", async () => {
    const { chain, state } = fakeChain({ token: USDC6 })
    await withServer(
      appWith({
        chain,
        ledger: memoryLedger(),
        transfer: transfer({
          source: { amount: "341.1234567", currency: "usdc", payment_rail: "ethereum" },
          source_deposit_instructions: {
            payment_rail: "ethereum",
            amount: "341.1234567",
            currency: "usdc",
            to_address: TO_ADDRESS,
          },
        }),
      }),
      async (base) => {
        const paid = await pay(base, "pay")
        expect(paid.status).toBe(502)
        expect(paid.body.error).toMatch(/funding refused: deposit amount does not fit/)
        expect(paid.body).toMatchObject({ transferId: "tr_1", toAddress: TO_ADDRESS })
        expect(state.burns).toEqual([])
      },
    )
  })

  it("refuses a transfer funded in another token, before anything moves", async () => {
    const { chain, state } = fakeChain()
    await withServer(
      appWith({
        chain,
        ledger: memoryLedger(),
        transfer: transfer({
          source: { amount: "341.12", currency: "usdt", payment_rail: "ethereum" },
          source_deposit_instructions: {
            payment_rail: "ethereum",
            amount: "341.12",
            currency: "usdt",
            to_address: TO_ADDRESS,
          },
        }),
      }),
      async (base) => {
        const paid = await pay(base, "pay")
        // `preparePayout` already refuses a source currency other than the configured one.
        expect([422, 502]).toContain(paid.status)
        expect(state.burns).toEqual([])
      },
    )
  })

  it("without a funding chain answers the address unfunded and the poll route 503", async () => {
    await withServer(appWith(), async (base) => {
      const paid = await pay(base, "pay")
      expect(paid.status).toBe(200)
      expect(paid.body.state).toBe("intended")
      expect(paid.body.funding).toBeUndefined()
      const view = await intentView(base, paid.body.intentId)
      expect(view.status).toBe(503)
    })
  })

  it("answers 404 for an intent the ledger never saw", async () => {
    await withServer(
      appWith({ chain: fakeChain().chain, ledger: memoryLedger() }),
      async (base) => {
        const view = await intentView(base, "nope")
        expect(view.status).toBe(404)
      },
    )
  })
})

async function deliveries(base: string, intentId: string, transferId: string, signed = true) {
  const res = await fetch(
    `${base}/tenants/${TENANT}/intents/${intentId}/deliveries/${transferId}`,
    {
      headers: signed ? { [HEADER]: credential(INTENT_PREIMAGE(TENANT, intentId)) } : {},
    },
  )
  return { status: res.status, body: (await res.json()) as any }
}

describe("Bridge's deliveries, read back by the intent", () => {
  beforeEach(() => {
    rows = new Map([[MESSAGE, nordwindRow()]])
  })

  const delivery = { rawBody: '{"event_id":"wh_1"}', signature: "t=1,v0=AA==" }

  it("serves nothing until a delivery arrives, then the bytes Bridge signed", async () => {
    const trail = createPayoutTrail()
    await withServer(appWith({ trail }), async (base) => {
      const paid = await pay(base, "pay")
      const intentId = paid.body.intentId as string
      const transferId = paid.body.deposit.transferId as string
      expect(await deliveries(base, intentId, transferId)).toEqual({
        status: 200,
        body: { deliveries: [] },
      })

      await trail.record({
        eventId: "wh_1",
        transferId,
        state: "awaiting_funds",
        attestation: null,
        reason: "not under test",
        webhook: delivery,
      })
      expect((await deliveries(base, intentId, transferId)).body).toEqual({
        deliveries: [delivery],
      })
    })
  })

  it("answers another intent, or a transfer it never created, as unknown", async () => {
    const trail = createPayoutTrail()
    await withServer(appWith({ trail }), async (base) => {
      const paid = await pay(base, "pay")
      const transferId = paid.body.deposit.transferId as string
      expect((await deliveries(base, "intent-other", transferId)).status).toBe(404)
      expect((await deliveries(base, paid.body.intentId, "tr_unknown")).status).toBe(404)
    })
  })

  it("refuses a read without the intent's credential", async () => {
    const trail = createPayoutTrail()
    await withServer(appWith({ trail }), async (base) => {
      const paid = await pay(base, "pay")
      const res = await deliveries(base, paid.body.intentId, paid.body.deposit.transferId, false)
      expect(res.status).toBe(401)
    })
  })

  it("answers 503 where bank payouts keep no trail", async () => {
    await withServer(appWith(), async (base) => {
      expect((await deliveries(base, "intent-1", "tr_1")).status).toBe(503)
    })
  })
})

describe("the transfer freshness window", () => {
  beforeEach(() => {
    rows = new Map([[MESSAGE, nordwindRow()]])
  })

  /** A body shaped as the settle route's schema takes it. Nothing in it is verified here. */
  const settleBody = (intentId: string, transferId: string, proof?: string[]) => ({
    intentId,
    transferId,
    invoiceProof: {
      raw: "AA==",
      leaves: [{ publicInputs: [], proofFields: [] }],
      keys: {
        leaf: { fields: [], hash: "0x0" },
        leafFinal: { fields: [], hash: "0x0" },
        leafB64: { fields: [], hash: "0x0" },
      },
    },
    payoutProof: {
      publicInputs: proof ?? Array.from({ length: 13 }, () => "0x0"),
      proofFields: Array.from({ length: 410 }, () => "0x0"),
      vk: { fields: Array.from({ length: 115 }, () => "0x0"), hash: "0x0" },
    },
  })

  /** `PayoutClaim` in proof order, carrying what this deposit and this service agree on. */
  function payoutProofFor(deposit: any) {
    const fields = Array.from({ length: 13 }, () => "0x0")
    fields[0] = `0x${(0x1125n).toString(16)}`
    fields[1] = payoutDestinationHash({ iban: IBAN })
    fields[8] = `0x${minorUnits(deposit.invoiced.amount).toString(16)}`
    fields[9] = `0x${packCurrency(deposit.invoiced.currency).toString(16)}`
    fields[10] = `0x${BigInt(toBaseUnits(deposit.amount, 18)).toString(16)}`
    return fields
  }

  async function settle(base: string, intentId: string, transferId: string, deposit?: any) {
    const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/settle`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [HEADER]: credential(SETTLE_PREIMAGE(TENANT, MESSAGE)),
      },
      body: JSON.stringify(
        settleBody(intentId, transferId, deposit ? payoutProofFor(deposit) : undefined),
      ),
    })
    return { status: res.status, body: (await res.json()) as any }
  }

  /** Bridge holding one aged transfer, and minting a fresh one for whatever replaces it. */
  function ageingBridge(ageSeconds: number): BridgeApi {
    const account = {
      id: "ext_1",
      currency: "eur",
      account_verification: { match_level: "match", validated_account_owner_name: "Nordwind GmbH" },
    }
    let created = 0
    const stale = transfer({ created_at: new Date(Date.now() - ageSeconds * 1000).toISOString() })
    const fresh = { ...transfer({ created_at: new Date().toISOString() }), id: "tr_fresh" }
    return {
      createExternalAccount: async () => account,
      externalAccount: async () => account,
      externalAccounts: async () => [account],
      reactivateExternalAccount: async () => account,
      createTransfer: async () => (created++ === 0 ? stale : fresh),
      transfer: async (id: string) => (id === "tr_fresh" ? fresh : stale),
    } as unknown as BridgeApi
  }

  const invoicePay = {
    headTimestamp: async () => now(),
    token: DAI,
    payer: "0xpayer",
    swapFactory: "0x1111111111111111111111111111111111111111",
    withdrawalDeductions: async () => ({ tip: 0n, cut: 0n }),
    payInvoice: async () => ({ escrowAddress: "0xescrow", txHash: "0xsettled" }),
  } as NonNullable<PayRouterDeps["escrow"]>["invoicePay"]

  it("refuses a claim against a transfer past the window, and creates a fresh one", async () => {
    const trail = createPayoutTrail()
    await withServer(
      appWith({ trail, bridge: ageingBridge(20 * 60), invoicePay, testMode: true }),
      async (base) => {
        const paid = await pay(base, "pay")
        expect(paid.status).toBe(200)
        const settled = await settle(base, paid.body.intentId, paid.body.deposit.transferId)
        expect(settled.status).toBe(409)
        expect(settled.body.error).toMatch(/too old to fund/)
        // `respondHttpError` spreads a refusal's details beside `error`.
        expect(settled.body.replacedBy).toBe("tr_fresh")
        expect(Number(settled.body.windowSeconds)).toBe(900)
        expect(Number(settled.body.ageSeconds)).toBeGreaterThan(900)
        // The replacement is this tenant's, or the page could not settle against it either.
        expect(await trail.deliveries("tr_fresh")).toMatchObject({ tenantId: TENANT })
      },
    )
  })

  it("settles against a transfer inside the window", async () => {
    const trail = createPayoutTrail()
    await withServer(
      appWith({ trail, bridge: ageingBridge(60), invoicePay, testMode: true }),
      async (base) => {
        const paid = await pay(base, "pay")
        const settled = await settle(
          base,
          paid.body.intentId,
          paid.body.deposit.transferId,
          paid.body.deposit,
        )
        expect(settled.status).toBe(200)
        expect(settled.body.txHash).toBe("0xsettled")
      },
    )
  })
})
