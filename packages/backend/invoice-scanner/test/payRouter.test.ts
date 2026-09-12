/**
 * The pay route, against the invoice this lane exists to pay: nordwind.example, DKIM pass with `d=`
 * aligned to the From domain, USD 312.40 parsed and NOT proven.
 *
 * Postgres-free: the route reads one row and writes none, so the store is a fake and the settlement
 * route and escrow are the two ports a real deployment fills in.
 */

import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { beforeEach, describe, expect, it } from "vitest"

import type { DkimVerdict } from "../src/mailCore.js"
import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  PAY_PREIMAGE,
  createPayRouter,
  type PayMode,
  type PayRouterDeps,
  type SettlementRoute,
} from "../src/routes/payRouter.js"
import type { InvoiceRow, Tenant } from "../src/store/PgInvoiceStore.js"
import {
  InvoiceProofRefused,
  type EscrowChain,
  type EscrowDeposit,
  type InvoiceWitness,
  type TokenRef,
} from "../src/pay/index.js"
import { withServer } from "./harness/withServer.js"
import type { PayoutDeps } from "../src/routes/payRouter.js"
import { BridgeError, type BridgeApi } from "../src/pay/index.js"
import { parseIban } from "../src/pay/payoutDetails.js"

const TENANT = "tenant-spilsbury"
const MESSAGE = "msg-nordwind-0142"
const HEADER = CREDENTIAL_HEADERS[0]

const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }
const ETH: TokenRef = { address: "0xeth", symbol: "ETH", decimals: 18 }

/** The wallet route's proof as the page sends it. The witness builder is stubbed, so only its shape is read. */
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
    ...over,
  }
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

const CLAIM_ORIGIN = "https://invoices.zk.money"
const WALLET_ORIGIN = "https://paylink.zk.money"
const BINDING = {
  proofRegistry: "0xregistry",
  oidcKeyRegistry: "0xoidc",
}

/** The route as a deployment fills it: a live price and a chain that takes the deposit. */
function lanes(quotedInput = "100000000000000000") {
  const state = {
    quotedInput,
    deposits: [] as EscrowDeposit[],
    invoices: [] as (InvoiceWitness | undefined)[],
  }
  const route: SettlementRoute = {
    quote: async () => ({
      quotedInput: state.quotedInput,
      quotedAt: now() - 60,
      deadline: now() + 300,
    }),
  }
  const chain: EscrowChain = {
    headTimestamp: async () => now(),
    deposit: async (deposit, invoice) => {
      state.deposits.push(deposit)
      state.invoices.push(invoice)
      return {
        escrowAddress: "0xescrow",
        partialAddress: "0xpartial",
        secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
        txHash: "0xtx",
        paylinkUrl: "https://paylink.zk.money/claim#01ab",
      }
    },
  }
  const escrow = {
    binding: BINDING,
    claimOrigin: CLAIM_ORIGIN,
    walletOrigin: WALLET_ORIGIN,
    windowSeconds: 2_592_000,
    chain,
    witness: async () => WITNESS,
  }
  return { state, route, escrow }
}

let rows = new Map<string, InvoiceRow>()

function appWith(over: Partial<PayRouterDeps> = {}) {
  const app = express()
  app.use(express.json())
  app.use(
    "/tenants",
    createPayRouter({
      store: { invoice: async (_t, id) => rows.get(id) ?? null },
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

interface Approval {
  mode?: PayMode
  value?: string
  currency?: string
  approvedMaxInput?: string
  acknowledgeFirstTimePayee?: boolean
  /** Pay without the invoice proof the wallet route funds against. */
  noProof?: boolean
}

async function post(base: string, a: Approval = {}, messageId = MESSAGE) {
  const mode = a.mode ?? "quote"
  const value = a.value ?? "312.40"
  const currency = a.currency ?? "USD"
  const body = {
    mode,
    invoiced: { value, currency },
    ...(a.approvedMaxInput ? { approvedMaxInput: a.approvedMaxInput } : {}),
    ...(a.acknowledgeFirstTimePayee ? { acknowledgeFirstTimePayee: true } : {}),
    ...(mode === "pay" && !a.noProof ? { invoiceProof: PROOF } : {}),
  }
  const preimage = PAY_PREIMAGE(TENANT, messageId, mode, value, currency, a.approvedMaxInput ?? "")
  const res = await fetch(`${base}/tenants/${TENANT}/invoices/${messageId}/pay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADER]: `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`,
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

/** Quote, then pay against the ceiling the quote showed — what the confirmation step does. */
async function quoteThenPay(base: string, a: Approval = {}) {
  const quoted = await post(base, a)
  return post(base, { ...a, mode: "pay", approvedMaxInput: quoted.body.debit.max })
}

beforeEach(() => {
  rows = new Map([[MESSAGE, nordwindRow()]])
})

describe("the credential", () => {
  it("refuses one minted to look at a price when it is spent paying", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const preimage = PAY_PREIMAGE(TENANT, MESSAGE, "quote", "312.40", "USD", "100500000000000000")
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/pay`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HEADER]: `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`,
        },
        body: JSON.stringify({
          mode: "pay",
          invoiced: { value: "312.40", currency: "USD" },
          approvedMaxInput: "100500000000000000",
        }),
      })
      expect(res.status).toBe(401)
    })
  })

  it("refuses one minted for a different total", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const preimage = PAY_PREIMAGE(TENANT, MESSAGE, "quote", "28.78", "USD", "")
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/${MESSAGE}/pay`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HEADER]: `${TENANT} ${createHash("sha256").update(preimage).digest("hex")}`,
        },
        body: JSON.stringify({ mode: "quote", invoiced: { value: "312.40", currency: "USD" } }),
      })
      expect(res.status).toBe(401)
    })
  })
})

describe("quoting", () => {
  it("pays the invoiced total exactly and caps the debit", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base)

      expect(status).toBe(200)
      expect(body.state).toBe("intended")
      expect(body.invoiced).toEqual({ value: "312.40", currency: "USD" })
      expect(body.receives).toMatchObject({ baseUnits: "312400000", display: "312.4" })
      expect(body.receives.token.symbol).toBe("USDC")
      // 0.1 ETH quoted, 50 bps of headroom, and the rest comes back.
      expect(body.debit).toMatchObject({
        quoted: "100000000000000000",
        quotedDisplay: "0.1",
        max: "100500000000000000",
        maxDisplay: "0.1005",
        bufferBps: 50,
      })
      expect(body.refundTo).toBe("0xpayer")
      expect(body.payee).toMatchObject({
        domain: "nordwind.example",
        firstTime: false,
        replyTo: "billing@nordwind.example",
      })
    })
  })

  it("says the total is parsed and never serialises it as proven", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { body } = await post(base)

      expect(body.evidence).toBe("parsed")
      expect(JSON.stringify(body)).not.toContain("proven")
      expect(body.commitment).toBeUndefined()
      expect(body.claim).toBeUndefined()
    })
  })

  it("moves no money", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      await post(base)
      expect(state.deposits).toHaveLength(0)
    })
  })

  it("prices a first-time payee without asking for the acknowledgement money needs", async () => {
    rows.set(
      MESSAGE,
      nordwindRow({
        payee: { domain: "nordwind.example", timesPaid: 0, firstPaidAt: null, lastPaidAt: null },
      }),
    )
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(200)
      expect(body.payee.firstTime).toBe(true)
    })
  })
})

describe("paying", () => {
  it("escrows and hands back the claim link the payee opens", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await quoteThenPay(base)

      expect(status).toBe(200)
      expect(state.deposits).toHaveLength(1)
      expect(body.state).toBe("escrowed")
      expect(body.txHash).toBe("0xtx")
      expect(body.claim.replyTo).toBe("billing@nordwind.example")
      expect(body.claim.url.startsWith(`${CLAIM_ORIGIN}/claim/`)).toBe(true)
      expect(body.claim.walletUrl).toBe("https://paylink.zk.money/claim#01ab")
      expect(body.claim.payeeLock).toBe(
        "0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0",
      )
      expect(body.claim.amount).toBe("312400000")
      expect(body.claim.commitment).toBe(body.commitment.commitment)
    })
  })

  // The pinned vector: the salt is fresh per payment, the two halves under it are not.
  it("commits the target invoice to the fields every other lane hashes", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { body } = await quoteThenPay(base)

      expect(body.commitment.payee).toBe(
        "0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0",
      )
      expect(body.commitment.invoice).toBe(
        "0x185527bc26e60c4554006f0697ccd662fae3a087f59bb4857d3cee874da8d63c",
      )
      expect(body.evidence).toBe("parsed")
    })
  })

  it("escrows the exact output, and tells the chain the figure is parsed", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { body } = await quoteThenPay(base)

      const [deposit] = state.deposits
      expect(deposit.amount).toBe("312400000")
      expect(deposit.tokenAddress).toBe(USDC.address)
      expect(deposit.sender).toBe("0xpayer")
      expect(deposit.evidence).toBe("parsed")
      expect(deposit.commitment).toBe(body.commitment.commitment)
    })
  })

  it("refuses a first-time payee that was not confirmed on its own", async () => {
    rows.set(
      MESSAGE,
      nordwindRow({
        payee: { domain: "nordwind.example", timesPaid: 0, firstPaidAt: null, lastPaidAt: null },
      }),
    )
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const refused = await quoteThenPay(base)
      expect(refused.status).toBe(409)
      expect(refused.body.payeeDomain).toBe("nordwind.example")
      expect(state.deposits).toHaveLength(0)

      const paid = await quoteThenPay(base, { acknowledgeFirstTimePayee: true })
      expect(paid.status).toBe(200)
      expect(state.deposits).toHaveLength(1)
    })
  })

  it("refuses a debit above the ceiling the payer approved", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const quoted = await post(base)
      state.quotedInput = "120000000000000000"

      const { status, body } = await post(base, {
        mode: "pay",
        approvedMaxInput: quoted.body.debit.max,
      })
      expect(status).toBe(409)
      expect(body.approved).toBe("100500000000000000")
      expect(state.deposits).toHaveLength(0)
    })
  })

  it("refuses to pay with no ceiling at all", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status } = await post(base, { mode: "pay" })
      expect(status).toBe(400)
    })
  })
})

describe("what cannot be paid", () => {
  it("refuses a sender whose signature does not align with the From domain", async () => {
    rows.set(MESSAGE, nordwindRow({ verification: { ...ALIGNED_PASS, aligned: false } }))
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(422)
      expect(body.error).toMatch(/not verified as the payee/)
      expect(state.deposits).toHaveLength(0)
    })
  })

  it("refuses an unsigned, a failed and a payee-less invoice alike", async () => {
    const { route, escrow } = lanes()
    const unpayable: InvoiceRow[] = [
      nordwindRow({ verification: { status: "absent" } }),
      nordwindRow({
        verification: {
          status: "fail",
          signingDomain: "nordwind.example",
          reason: "body hash did not verify",
          repair: { attempted: true, applied: null },
        },
      }),
      nordwindRow({ payee: { domain: "", timesPaid: 2, firstPaidAt: null, lastPaidAt: null } }),
    ]
    await withServer(appWith({ route, escrow }), async (base) => {
      for (const row of unpayable) {
        rows.set(MESSAGE, row)
        expect((await post(base)).status).toBe(422)
      }
    })
  })

  it("refuses a From address outside the verified payee domain", async () => {
    rows.set(MESSAGE, nordwindRow({ fromAddress: "billing@nordwind.example.evil.example" }))
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      expect((await post(base)).status).toBe(422)
    })
  })

  it("refuses an invoice with no total to pay", async () => {
    rows.set(MESSAGE, nordwindRow({ parsed: null }))
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      expect((await post(base)).status).toBe(422)
    })
  })

  it("refuses a total that is not the row's", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base, { value: "28.78" })
      expect(status).toBe(409)
      expect(body.value).toBe("312.40")
    })
  })

  it("refuses a currency the deployment cannot settle exactly", async () => {
    rows.set(
      MESSAGE,
      nordwindRow({ parsed: { value: "312.40", currency: "GBP", margin: 3.1, candidates: 5 } }),
    )
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base, { currency: "GBP" })
      expect(status).toBe(422)
      expect(body.error).toMatch(/no settlement token for GBP/)
    })
  })

  it("refuses a row already settled", async () => {
    rows.set(MESSAGE, nordwindRow({ paymentState: "paid", paidTxReference: "tx-1" }))
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(409)
      expect(body.txReference).toBe("tx-1")
    })
  })

  it("refuses an unknown invoice", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      expect((await post(base, {}, "msg-nope")).status).toBe(404)
    })
  })
})

describe("lanes that are not wired", () => {
  it("says so instead of pretending, and still quotes without an escrow", async () => {
    const { route } = lanes()
    await withServer(appWith({}), async (base) => {
      expect((await post(base)).status).toBe(503)
    })
    await withServer(appWith({ route }), async (base) => {
      expect((await post(base)).status).toBe(200)
      const quoted = await post(base)
      const paid = await post(base, { mode: "pay", approvedMaxInput: quoted.body.debit.max })
      expect(paid.status).toBe(503)
    })
  })

  it("refuses to escrow with no chain, and names what it could not read", async () => {
    const { route, escrow } = lanes()
    await withServer(appWith({ route, escrow: { ...escrow, chain: undefined } }), async (base) => {
      const quoted = await post(base)
      const { status, body } = await post(base, {
        mode: "pay",
        approvedMaxInput: quoted.body.debit.max,
      })
      expect(status).toBe(503)
      // The claim window closes on the L2 clock, so a wall clock cannot stand in for a node.
      expect(body.error).toMatch(/no chain configured/)
    })
  })

  it("answers 502 when the route cannot price it", async () => {
    const route: SettlementRoute = {
      quote: async () => {
        throw new Error("no liquidity")
      },
    }
    await withServer(appWith({ route }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(502)
      expect(body.error).toMatch(/route quote failed/)
    })
  })

  it("refuses a quote whose deadline has already passed", async () => {
    const route: SettlementRoute = {
      quote: async () => ({
        quotedInput: "100000000000000000",
        quotedAt: now() - 600,
        deadline: now() - 1,
      }),
    }
    await withServer(appWith({ route }), async (base) => {
      expect((await post(base)).status).toBe(502)
    })
  })
})

describe("the bank route", () => {
  const unreached = async (): Promise<never> => {
    throw new Error("not reached")
  }
  const payout: PayoutDeps = {
    config: {
      customerId: "customer",
      source: { chain: "ethereum", currency: "usdc" },
      acceptCloseMatch: false,
    },
    bridgeKeyHash: 0x1125n,
    transferFreshnessSeconds: 900,
    bridge: {
      createExternalAccount: unreached,
      createTransfer: unreached,
      transfer: unreached,
      externalAccount: unreached,
      externalAccounts: unreached,
      reactivateExternalAccount: unreached,
    } satisfies BridgeApi,
    suppliers: { supplier: async () => ({ fallback: {}, knownIbans: [] }) },
    remember: async () => {},
  }

  it("refuses an invoice the provider cannot file rather than routing it to a wallet", async () => {
    const { route, escrow } = lanes()
    // An account with no name and no address behind it: nothing to open a Bridge account under.
    rows.set(MESSAGE, nordwindRow({ payout: { iban: parseIban("DE89370400440532013000")! } }))
    await withServer(appWith({ route, escrow, payout }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(422)
      expect(body.error).toMatch(/not payable to a bank account: the invoice does not print/)
    })
  })

  // The invoice is fine; the provider has not opened the rail to us. The page shows these words.
  it("answers a rail the provider has not enabled with the provider's own requirements", async () => {
    const { route, escrow } = lanes()
    rows.set(
      MESSAGE,
      nordwindRow({
        parsed: { value: "312.40", currency: "EUR", margin: 3.1, candidates: 5 },
        payout: {
          iban: parseIban("DE89370400440532013000")!,
          accountName: "Nordwind GmbH",
          address: { streetLine1: "Hafenstrasse 12", city: "Hamburg", postalCode: "20457" },
        },
      }),
    )
    const refusing: PayoutDeps = {
      ...payout,
      bridge: {
        ...payout.bridge,
        createExternalAccount: async () => {
          throw new BridgeError(
            403,
            "/customers/customer/external_accounts",
            JSON.stringify({
              code: "endorsement_requirements_not_met",
              message: "Please review and complete the listed requirements.",
              requirements: { kyc_with_proof_of_address: "https://bridge.example/kyc/abc" },
            }),
          )
        },
      },
    }
    const tokens = { funding: ETH, settlement: { USD: USDC, EUR: USDC } }
    await withServer(appWith({ route, escrow, payout: refusing, tokens }), async (base) => {
      const { status, body } = await post(base, {
        mode: "pay",
        currency: "EUR",
        approvedMaxInput: "100500000000000000",
        acknowledgeFirstTimePayee: true,
      })
      expect(status).toBe(422)
      expect(body.error).toBe(
        "payout provider has not enabled this rail for the account: eur on sepa; requires kyc_with_proof_of_address",
      )
    })
  })

  it("names the missing provider when an invoice with an account is quoted to a wallet", async () => {
    const { route, escrow } = lanes()
    rows.set(MESSAGE, nordwindRow({ payout: { iban: parseIban("DE89370400440532013000")! } }))
    await withServer(appWith({ route, escrow }), async (base) => {
      const { status, body } = await post(base)
      expect(status).toBe(200)
      expect(body.route).toBe("wallet")
      expect(body.bankRefusal).toBe("no payout provider is configured")
    })
  })
})

describe("paying to a wallet", () => {
  it("funds the escrow through the invoice proof", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const paid = await quoteThenPay(base)
      expect(paid.status).toBe(200)
      expect(state.invoices).toEqual([WITNESS])
      expect(paid.body.escrowTx).toEqual({ invoice: true })
    })
  })

  it("refuses a payment that carries no invoice proof, before any deposit", async () => {
    const { state, route, escrow } = lanes()
    await withServer(appWith({ route, escrow }), async (base) => {
      const paid = await quoteThenPay(base, { noProof: true })
      expect(paid.status).toBe(422)
      expect(paid.body.error).toMatch(/needs the invoice proof/)
      expect(state.deposits).toHaveLength(0)
    })
  })

  it("refuses a proof of another invoice, before any deposit", async () => {
    const { state, route, escrow } = lanes()
    const refusing = {
      ...escrow,
      witness: async (): Promise<InvoiceWitness> => {
        throw new InvoiceProofRefused("the leaves hash another body than the one this signature covers")
      },
    }
    await withServer(appWith({ route, escrow: refusing }), async (base) => {
      const paid = await quoteThenPay(base)
      expect(paid.status).toBe(409)
      expect(paid.body.error).toMatch(/invoice proof refused: the leaves hash another body/)
      expect(state.deposits).toHaveLength(0)
    })
  })
})
