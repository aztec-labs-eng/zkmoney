/**
 * The handoff: the service mints what the payer's wallet needs and signs nothing.
 *
 * The terms carry no payer, the funded amount is Bridge's source plus what L1 takes on the way, and
 * a payout proof that does not match this transfer is refused before any link exists. The wallet's
 * own routes are ungated — the token is the whole credential — so a wrong token and a link that
 * never existed have to answer identically.
 */

import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { beforeEach, describe, expect, it } from "vitest"

import type { DkimVerdict } from "../src/mailCore.js"
import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  HANDOFF_PREIMAGE,
  PAY_PREIMAGE,
  SETTLE_PREIMAGE,
  createPayRouter,
  type PayRouterDeps,
} from "../src/routes/payRouter.js"
import { HANDOFF_TOKEN_HEADER, createHandoffRouter } from "../src/routes/handoffRouter.js"
import { createHandoffStore, type HandoffStore } from "../src/pay/handoff.js"
import type { InvoiceRow, Tenant } from "../src/store/PgInvoiceStore.js"
import {
  payoutDestinationHash,
  toBaseUnits,
  type BridgeApi,
  type TokenRef,
  type Transfer,
} from "../src/pay/index.js"
import { minorUnits, packCurrency } from "../src/pay/invoiceEscrowPay.js"
import { INVOICE_SWAP_RELAYER_TIP } from "@obsidion/core/constants"
import { invoiceFunded } from "@obsidion/sdk"
import { createPayoutTrail, type PayoutTrail } from "../app.js"
import { withServer } from "./harness/withServer.js"

const TENANT = "tenant-spilsbury"
const MESSAGE = "msg-nordwind-0142"
const HEADER = CREDENTIAL_HEADERS[0]
const IBAN = "DE89370400440532013000"
const TO_ADDRESS = "0x1111111111111111111111111111111111111111"
const BRIDGE_KEY_HASH = 0x1125n
const DKIM_KEY_HASH = 0x2n

/** What the portal deducts on the way to the deposit address: the flat tip, then the funding cut. */
const TIP = 100_000_000_000_000_000n
const CUT = 20_000_000_000_000_000n

/** The sandbox shape: one 18-decimal token standing for USDC on ethereum. */
const DAI: TokenRef = { address: "0xdai", symbol: "DAI", decimals: 18 }

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const now = () => Math.floor(Date.now() / 1000)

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

function credential(preimage: string): string {
  return `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`
}

function nordwindRow(): InvoiceRow {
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
  }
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

const account = {
  id: "ext_1",
  currency: "eur",
  account_verification: {
    match_level: "match" as const,
    validated_account_owner_name: "Nordwind GmbH",
  },
}

function fakeBridge(): BridgeApi {
  return {
    createExternalAccount: async () => account,
    externalAccount: async () => account,
    externalAccounts: async () => [account],
    reactivateExternalAccount: async () => account,
    createTransfer: async () => transfer(),
    transfer: async () => transfer(),
  } as unknown as BridgeApi
}

/** Bridge holding one aged transfer, and minting a fresh one for whatever replaces it. */
function ageingBridge(ageSeconds: number): BridgeApi {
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

/** Signs nothing: the handoff path reads the token, the deductions and the clock, and no more. */
const invoicePay = {
  headTimestamp: async () => now(),
  token: DAI,
  payer: "0xservice-must-not-be-the-payer",
  swapFactory: "0x1111111111111111111111111111111111111111",
  withdrawalDeductions: async () => ({ tip: TIP, cut: CUT }),
  payInvoice: async () => {
    throw new Error("the handoff path must not send a transaction")
  },
} as NonNullable<PayRouterDeps["escrow"]>["invoicePay"]

let rows = new Map<string, InvoiceRow>()

function appWith(
  args: {
    store?: HandoffStore
    trail?: PayoutTrail
    bridge?: BridgeApi
    testMode?: boolean
    withoutChain?: boolean
  } = {},
) {
  const app = express()
  app.use(express.json())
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
      invoicePay: args.withoutChain ? undefined : invoicePay,
      // What the witness rebuilds from the page's proof is not under test here.
      witness: async () => ({
        now: now(),
        leafCount: 3,
        dkim: ["0xd1"],
        candidates: ["0xc1"],
        capsules: [{ slot: 0, fields: ["0xf1"] }],
        dkimKeyHash: DKIM_KEY_HASH,
        signingDomain: "nordwind.example",
        bodyDigest: "",
      }),
    },
    payout: {
      config: { customerId: "cust_us", source: { chain: "ethereum", currency: "usdc" } },
      bridgeKeyHash: BRIDGE_KEY_HASH,
      transferFreshnessSeconds: 900,
      bridge: args.bridge ?? fakeBridge(),
      suppliers: { supplier: async () => ({ fallback: {}, knownIbans: [] }) },
      remember: args.trail ? args.trail.remember : async () => {},
      ...(args.trail ? { deliveries: args.trail.deliveries } : {}),
    },
    ...(args.store ? { handoffs: args.store } : {}),
  }
  if (args.withoutChain) {
    deps.escrow!.chain = undefined
    deps.escrow!.witness = undefined
  }
  app.use("/tenants", createPayRouter(deps))
  if (args.store) app.use(createHandoffRouter({ store: args.store }))
  return app
}

async function pay(base: string) {
  const body = {
    mode: "pay",
    invoiced: { value: "312.40", currency: "EUR" },
    approvedMaxInput: "999000000000000000000",
  }
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/pay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADER]: credential(
        PAY_PREIMAGE(TENANT, MESSAGE, "pay", "312.40", "EUR", body.approvedMaxInput),
      ),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as any }
}

/** `PayoutClaim` in proof order, carrying what this deposit and this service agree on. */
function payoutProofFor(deposit: any, over: Record<number, string> = {}) {
  const fields = Array.from({ length: 13 }, () => "0x0")
  fields[0] = `0x${BRIDGE_KEY_HASH.toString(16)}`
  fields[1] = payoutDestinationHash({ iban: IBAN })
  fields[8] = `0x${minorUnits(deposit.invoiced.amount).toString(16)}`
  fields[9] = `0x${packCurrency(deposit.invoiced.currency).toString(16)}`
  fields[10] = `0x${BigInt(toBaseUnits(deposit.amount, 18)).toString(16)}`
  for (const [i, value] of Object.entries(over)) fields[Number(i)] = value
  return fields
}

function handoffBody(intentId: string, transferId: string, publicInputs?: string[]) {
  return {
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
      publicInputs: publicInputs ?? Array.from({ length: 13 }, () => "0x0"),
      proofFields: Array.from({ length: 410 }, () => "0x0"),
      vk: { fields: Array.from({ length: 115 }, () => "0x0"), hash: "0x0" },
    },
  }
}

async function mint(base: string, intentId: string, transferId: string, publicInputs?: string[]) {
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/handoff`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADER]: credential(HANDOFF_PREIMAGE(TENANT, MESSAGE)),
    },
    body: JSON.stringify(handoffBody(intentId, transferId, publicInputs)),
  })
  return { status: res.status, body: (await res.json()) as any }
}

/** Pay, then hand off against the deposit that answered. */
async function payAndMint(base: string, over: Record<number, string> = {}) {
  const paid = await pay(base)
  expect(paid.status).toBe(200)
  const minted = await mint(
    base,
    paid.body.intentId,
    paid.body.deposit.transferId,
    payoutProofFor(paid.body.deposit, over),
  )
  return { paid, minted }
}

const read = (base: string, id: string, token: string, suffix = "") =>
  fetch(`${base}/handoff/${id}${suffix}`, { headers: { [HANDOFF_TOKEN_HEADER]: token } })

async function prepareTransfer(base: string, intentId: string, transferId: string) {
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/handoff-transfer`, {
    method: "POST", headers: { "content-type": "application/json", [HEADER]: credential(HANDOFF_PREIMAGE(TENANT, MESSAGE)) },
    body: JSON.stringify({ intentId, transferId }),
  })
  return { status: res.status, body: await res.json() as any }
}

describe("client handoff transfer preparation", () => {
  it("works outside test mode with no L2 node, depositor, proof package or handoff store", async () => {
    const trail = createPayoutTrail()
    const app = appWith({ trail, withoutChain: true })
    await withServer(app, async base => {
      const paid = await pay(base)
      expect(paid.status).toBe(200)
      const prepared = await prepareTransfer(base, paid.body.intentId, paid.body.deposit.transferId)
      expect(prepared.status).toBe(200)
      expect(prepared.body.deposit.toAddress).toBe(paid.body.deposit.toAddress)
      expect(prepared.body.expiresAt).toBeGreaterThan(Date.now())
      expect(prepared.body).not.toHaveProperty("terms")
      expect(prepared.body).not.toHaveProperty("invoice")
    })
  })
  it("does not reveal instructions for an unrelated transfer", async () => {
    const app = appWith({ trail: createPayoutTrail(), withoutChain: true })
    await withServer(app, async base => {
      expect((await prepareTransfer(base, "unknown", "tr_unknown")).status).toBe(404)
    })
  })
  it("refreshes an expired transfer without the invoice proof or an L2 node", async () => {
    await withServer(appWith({ trail: createPayoutTrail(), withoutChain: true, bridge: ageingBridge(1800) }), async base => {
      const paid = await pay(base)
      expect(paid.status).toBe(200)
      const stale = await prepareTransfer(base, paid.body.intentId, paid.body.deposit.transferId)
      expect(stale.status).toBe(409)
      expect(stale.body.replacedBy).toBe("tr_fresh")
      const fresh = await prepareTransfer(base, paid.body.intentId, "tr_fresh")
      expect(fresh.status).toBe(200)
      expect(fresh.body.expiresAt).toBeGreaterThan(Date.now())
    })
  })
})

beforeEach(() => {
  rows = new Map([[MESSAGE, nordwindRow()]])
})

describe("minting a handoff", () => {
  it("answers terms that name no payer, so the wallet supplies its own", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { paid, minted } = await payAndMint(base)
      expect(minted.status).toBe(200)
      expect(Object.keys(minted.body.terms)).not.toContain("payer")
      expect(minted.body.terms.payer).toBeUndefined()
      expect(minted.body).toMatchObject({
        intentId: paid.body.intentId,
        transferId: "tr_1",
        show: {
          payeeDomain: "nordwind.example",
          account: IBAN,
          invoiced: { value: "312.40", currency: "eur" },
        },
      })
      expect(minted.body.handoffId).toMatch(/^[A-Za-z0-9_-]{20,}$/)
      expect(minted.body.token).toMatch(/^[A-Za-z0-9_-]{20,}$/)
      expect(minted.body.token).not.toBe(minted.body.handoffId)
      expect(minted.body.deposit.toAddress).toBe(TO_ADDRESS)
      // Every bigint crosses as a decimal string.
      expect(minted.body.terms.bridgeKeyHash).toBe(BRIDGE_KEY_HASH.toString())
      expect(minted.body.terms.dkimKeyHash).toBe(DKIM_KEY_HASH.toString())
      expect(minted.body.terms.invoiceMinor).toBe("31240")
      expect(minted.body.terms.currency).toBe(packCurrency("EUR").toString())
      expect(minted.body.terms.token).toBe(DAI.address)
    })
  })

  it("funds the escrow for the swap that yields Bridge's source amount, plus what L1 and the relayer take", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { minted } = await payAndMint(base)
      const source = BigInt(toBaseUnits(minted.body.deposit.amount, 18))
      expect(source).toBe(341_120_000_000_000_000_000n)
      expect(BigInt(minted.body.terms.funded)).toBe(
        invoiceFunded(source, { tip: TIP, cut: CUT }, INVOICE_SWAP_RELAYER_TIP),
      )
      expect(minted.body.terms.swapFactory).toBe(invoicePay!.swapFactory)
      expect(BigInt(minted.body.terms.relayerTip)).toBe(INVOICE_SWAP_RELAYER_TIP)
    })
  })

  it("refuses a proof for another account, figure or currency before a link exists", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const other = await payAndMint(base, { 1: payoutDestinationHash({ iban: "GB00OTHER" }) })
      expect(other.minted.status).toBe(409)
      expect(other.minted.body.error).toMatch(/names another account/)
      expect(other.minted.body.handoffId).toBeUndefined()

      const figure = await payAndMint(base, { 8: "0x1" })
      expect(figure.minted.status).toBe(409)
      expect(figure.minted.body.error).toMatch(/names another figure/)

      const currency = await payAndMint(base, { 9: `0x${packCurrency("USD").toString(16)}` })
      expect(currency.minted.status).toBe(409)
      expect(currency.minted.body.error).toMatch(/another currency/)

      const key = await payAndMint(base, { 0: "0x9999" })
      expect(key.minted.status).toBe(409)
      expect(key.minted.body.error).toMatch(/signed by another key/)
    })
  })

  it("answers 409 with the replacement when the transfer is past the window", async () => {
    const store = createHandoffStore()
    const trail = createPayoutTrail()
    await withServer(
      appWith({ store, trail, bridge: ageingBridge(20 * 60) }),
      async (base) => {
        const paid = await pay(base)
        const stale = await mint(base, paid.body.intentId, paid.body.deposit.transferId)
        expect(stale.status).toBe(409)
        expect(stale.body.error).toMatch(/too old to fund/)
        expect(stale.body.replacedBy).toBe("tr_fresh")
        expect(Number(stale.body.windowSeconds)).toBe(900)
        // The replacement is this tenant's, or the page could not hand off against it either.
        expect(await trail.deliveries("tr_fresh")).toMatchObject({ tenantId: TENANT })
      },
    )
  })

  it("answers 503 where no store is wired", async () => {
    await withServer(appWith({ trail: createPayoutTrail() }), async (base) => {
      const paid = await pay(base)
      const refused = await mint(base, paid.body.intentId, paid.body.deposit.transferId)
      expect(refused.status).toBe(503)
    })
  })
})

describe("the wallet's routes", () => {
  it("serves the proofs to the token, and one 404 to everything else", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { paid, minted } = await payAndMint(base)
      const { handoffId, token } = minted.body

      const res = await read(base, handoffId, token)
      expect(res.status).toBe(200)
      expect(res.headers.get("referrer-policy")).toBe("no-referrer")
      expect(res.headers.get("cache-control")).toBe("no-store")
      const view = (await res.json()) as any
      expect(view).toMatchObject({
        intentId: paid.body.intentId,
        transferId: "tr_1",
        terms: minted.body.terms,
        deposit: minted.body.deposit,
        show: minted.body.show,
        sent: null,
      })
      expect(view.payout.publicInputs).toHaveLength(13)
      expect(view.payout.proofFields).toHaveLength(410)
      expect(view.payout.vk.fields).toHaveLength(115)
      expect(view.invoice).toMatchObject({
        leafCount: 3,
        dkim: ["0xd1"],
        candidates: ["0xc1"],
        capsules: [{ slot: 0, fields: ["0xf1"] }],
        dkimKeyHash: DKIM_KEY_HASH.toString(),
      })
      // The capability never travels back out.
      expect(view.token).toBeUndefined()

      const wrong = await read(base, handoffId, "not-the-token-at-all-aaaaaaaa")
      const unknown = await read(base, "nCXCpVX0Zv0ycZ7fCcq6vHnj7O2C3m2p", token)
      expect(wrong.status).toBe(404)
      expect(unknown.status).toBe(404)
      expect(await wrong.json()).toEqual(await unknown.json())

      const bare = await fetch(`${base}/handoff/${handoffId}`)
      expect(bare.status).toBe(401)
    })
  })

  it("records what the wallet sent, and the status route reports it", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { minted } = await payAndMint(base)
      const { handoffId, token } = minted.body

      const before = await read(base, handoffId, token, "/status")
      expect(await before.json()).toEqual({ sent: null })

      const sent = await fetch(`${base}/handoff/${handoffId}/sent`, {
        method: "POST",
        headers: { "content-type": "application/json", [HANDOFF_TOKEN_HEADER]: token },
        body: JSON.stringify({ txHash: "0xabc", escrowAddress: "0xe5c0" }),
      })
      expect(sent.status).toBe(200)
      expect(await sent.json()).toEqual({ ok: true })

      const after = (await (await read(base, handoffId, token, "/status")).json()) as any
      expect(after.sent).toMatchObject({ txHash: "0xabc", escrowAddress: "0xe5c0" })
      expect(after.sent.at).toBeGreaterThan(0)
      // The poll stays cheap: no proofs on it.
      expect(Object.keys(after)).toEqual(["sent"])

      const view = (await (await read(base, handoffId, token)).json()) as any
      expect(view.sent).toMatchObject({ txHash: "0xabc" })
    })
  })

  it("takes the same transaction twice and refuses a second, different one", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { minted } = await payAndMint(base)
      const { handoffId, token } = minted.body
      const report = (txHash: string) =>
        fetch(`${base}/handoff/${handoffId}/sent`, {
          method: "POST",
          headers: { "content-type": "application/json", [HANDOFF_TOKEN_HEADER]: token },
          body: JSON.stringify({ txHash, escrowAddress: "0xe5c0" }),
        })

      expect((await report("0xabc")).status).toBe(200)
      expect((await report("0xabc")).status).toBe(200)
      const clash = await report("0xdef")
      expect(clash.status).toBe(409)
      expect((await clash.json()).txHash).toBe("0xabc")
    })
  })

  it("refuses to record against a wrong token", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const { minted } = await payAndMint(base)
      const res = await fetch(`${base}/handoff/${minted.body.handoffId}/sent`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HANDOFF_TOKEN_HEADER]: "not-the-token-at-all-aaaaaaaa",
        },
        body: JSON.stringify({ txHash: "0xabc", escrowAddress: "0xe5c0" }),
      })
      expect(res.status).toBe(404)
    })
  })
})

describe("settling here", () => {
  it("stays a 404 outside test mode: custody belongs to the payer's wallet", async () => {
    const store = createHandoffStore()
    await withServer(appWith({ store, trail: createPayoutTrail() }), async (base) => {
      const paid = await pay(base)
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/settle`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HEADER]: credential(SETTLE_PREIMAGE(TENANT, MESSAGE)),
        },
        body: JSON.stringify(handoffBody(paid.body.intentId, paid.body.deposit.transferId)),
      })
      expect(res.status).toBe(404)
      expect((await res.json()).error).toMatch(/settled by the payer's wallet/)
    })
  })
})
