/** Adversarial probes against POST /tenants/:t/invoices/:m/pay. */

import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { describe, expect, it } from "vitest"

import type { DkimVerdict } from "../src/mailCore.js"
import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  PAY_PREIMAGE,
  createPayRouter,
  type PayRouterDeps,
  type SettlementRoute,
} from "../src/routes/payRouter.js"
import type { InvoiceRow, Tenant } from "../src/store/PgInvoiceStore.js"
import type { EscrowChain, EscrowDeposit, InvoiceWitness, TokenRef } from "../src/pay/index.js"
import { withServer } from "./harness/withServer.js"

const TENANT = "tenant-spilsbury"
const MESSAGE = "msg-nordwind-0142"
const HEADER = CREDENTIAL_HEADERS[0]
const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }
const ETH: TokenRef = { address: "0xeth", symbol: "ETH", decimals: 18 }

/** The wallet route's proof, and the witness a stubbed builder answers for it. */
const KEY = { fields: [], hash: "0x0" }
const PROOF = {
  raw: "AA==",
  leaves: [{ publicInputs: [], proofFields: [] }],
  keys: { leaf: KEY, leafFinal: KEY, leafB64: KEY },
}
const WITNESS: InvoiceWitness = {
  now: 0,
  leafCount: 1,
  dkim: [],
  candidates: [],
  capsules: [],
  dkimKeyHash: 0n,
  signingDomain: "nordwind.example",
  bodyDigest: "",
}

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const row: InvoiceRow = {
  gmailMessageId: MESSAGE,
  gmailThreadId: "thread-nordwind",
  receivedAt: new Date("2026-02-14T10:04:00.000Z"),
  subject: "Receipt",
  fromAddress: "Nordwind <billing@nordwind.example>",
  payee: { domain: "nordwind.example", timesPaid: 3, firstPaidAt: null, lastPaidAt: null },
  verification: ALIGNED_PASS,
  parsed: { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 },
  reference: "NW-2026-0142",
  dueDate: null,
  payout: null,
  proven: null,
  proofJob: null,
  paymentState: "unpaid",
  paidTxReference: null,
  paidAt: null,
  provability: null,

  firstSeenAt: new Date("2026-02-14T10:05:00.000Z"),
}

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

function lanes() {
  const deposits: EscrowDeposit[] = []
  const route: SettlementRoute = {
    quote: async () => ({
      quotedInput: "100000000000000000",
      quotedAt: now() - 60,
      deadline: now() + 300,
    }),
  }
  const chain: EscrowChain = {
    headTimestamp: async () => now(),
    deposit: async (deposit) => {
      deposits.push(deposit)
      return {
        escrowAddress: `0xescrow${deposits.length}`,
        partialAddress: "0xpartial",
        secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
        txHash: `0xtx${deposits.length}`,
        paylinkUrl: "https://paylink.zk.money/claim#01ab",
      }
    },
  }
  return {
    deposits,
    route,
    escrow: {
      binding: BINDING,
      claimOrigin: ORIGIN,
      walletOrigin: WALLET_ORIGIN,
      windowSeconds: 2_592_000,
      chain,
      witness: async () => WITNESS,
    },
  }
}

const ORIGIN = "https://invoices.zk.money"
const WALLET_ORIGIN = "https://paylink.zk.money"
const BINDING = {
  proofRegistry: "0xregistry",
  oidcKeyRegistry: "0xoidc",
}

function appWith(over: Partial<PayRouterDeps>) {
  const app = express()
  app.use(express.json())
  app.use(
    "/tenants",
    createPayRouter({
      store: { invoice: async (_t, id) => (id === MESSAGE ? row : null) },
      gate: {
        testMode: false,
        verifiers: [new StubVerifier()],
        tenants: { tenantForCredential: async (id) => (id === TENANT ? tenant : null) },
      },
      tokens: { funding: ETH, settlement: { USD: USDC } },
      payer: "0xpayer",
      ...over,
    }),
  )
  return app
}

async function post(base: string, mode: "quote" | "pay", approvedMaxInput?: string) {
  const value = "312.40"
  const currency = "USD"
  const preimage = PAY_PREIMAGE(TENANT, MESSAGE, mode, value, currency, approvedMaxInput ?? "")
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/pay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADER]: `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`,
    },
    body: JSON.stringify({
      mode,
      invoiced: { value, currency },
      ...(approvedMaxInput ? { approvedMaxInput } : {}),
      ...(mode === "pay" ? { invoiceProof: PROOF } : {}),
    }),
  })
  return { status: res.status, body: (await res.json()) as any }
}

describe("paying the same invoice twice", () => {
  it("escrows the full invoiced total a second time, with no refusal", async () => {
    const { deposits, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const quoted = await post(base, "quote")
      const first = await post(base, "pay", quoted.body.debit.max)
      const second = await post(base, "pay", quoted.body.debit.max)

      console.log("first :", first.status, first.body.intentId, first.body.txHash)
      console.log("second:", second.status, second.body.intentId, second.body.txHash)
      console.log(
        "deposits:",
        deposits.map((d) => `${d.amount} ${d.tokenAddress} -> ${d.emailHash} @${d.commitment}`),
      )

      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect(deposits).toHaveLength(2)
      expect(deposits[0]!.amount).toBe(deposits[1]!.amount)
      expect(deposits[0]!.commitment).not.toBe(deposits[1]!.commitment)
    })
  })
})

describe("evidence never crosses tiers", () => {
  it("a parsed row answers evidence=parsed on both modes and has no proven field", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const quoted = await post(base, "quote")
      const paid = await post(base, "pay", quoted.body.debit.max)
      console.log("quote evidence:", quoted.body.evidence, "pay evidence:", paid.body.evidence)
      console.log("claim link amount fields:", JSON.stringify(paid.body.claim))
      expect(quoted.body.evidence).toBe("parsed")
      expect(paid.body.evidence).toBe("parsed")
      expect(JSON.stringify(paid.body)).not.toContain('"proven"')
    })
  })
})

describe("no float reaches the wire", () => {
  it("every money field on the pay response is a string", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const quoted = await post(base, "quote")
      const b = quoted.body
      const money = [
        b.invoiced.value,
        b.receives.baseUnits,
        b.receives.display,
        b.debit.quoted,
        b.debit.quotedDisplay,
        b.debit.max,
        b.debit.maxDisplay,
      ]
      console.log("money fields:", money.map((m) => `${typeof m}:${m}`).join(" "))
      for (const m of money) expect(typeof m).toBe("string")
    })
  })
})
