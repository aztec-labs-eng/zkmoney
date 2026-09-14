/**
 * invoice-scanner — points at a business's accounts-payable mailbox, verifies each message against
 * the sender's DKIM signature, extracts the payable total, and serves the digest the wallet renders.
 * Proofs are queued to the prover service and paying to a wallet happens in the wallet; a supplier
 * who printed a bank account on their own signed invoice is paid from here, through Bridge.
 *
 * `GET /health` names every lane and what it is actually doing. Half of them are wired to things
 * that do not exist yet, and the failure that costs money is one of them falling back quietly.
 *
 * Factory + guarded main (account-service shape): createApp(config) returns the app plus shutdown
 * and never listens; main() listens only when run directly, which is what keeps it testable.
 */

import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { loadConfig, type InvoiceScannerConfig } from "./src/config.js"
import { createPool, type Pool } from "./src/db/pool.js"
import { GoogleOAuthClient } from "./src/auth/googleOAuth.js"
import { GmailTokenService } from "./src/auth/GmailTokenService.js"
import { PgTokenStore } from "./src/auth/PgTokenStore.js"
import { createAuthRouter } from "./src/auth/router.js"
import { TenantKeyVerifier } from "./src/auth/TenantKeyVerifier.js"
import {
  CREDENTIAL_HEADERS,
  createClaimRouter,
  createCredentialRouter,
  createHandoffRouter,
  createInvoiceRouter,
  createSettleRouter,
  createWebhookRouter,
  type PayoutLedger,
} from "./src/routes/index.js"
import {
  createPayRouter,
  type FundedIntent,
  type FundingLedger,
  type SettlementRoute,
} from "./src/routes/payRouter.js"
import type { FieldHex } from "./src/pay/fields.js"
import { bridgeKeyHash } from "./src/pay/payoutAttestation.js"
import type { Attestation, PayoutDestination } from "./src/pay/payoutAttestation.js"
import type { ClaimRecord } from "./src/pay/claim.js"
import { createHandoffStore, type HandoffStore } from "./src/pay/handoff.js"
import { HttpBridgeApi } from "./src/pay/bridgeApi.js"
import { PgInvoiceStore } from "./src/store/PgInvoiceStore.js"
import { createMailboxScanner } from "./src/scan/index.js"
import { GmailClient } from "./src/gmail/client.js"
import { RateBudget } from "./src/gmail/rateBudget.js"
import type { MailboxReader } from "./src/scan/ports.js"
import { createScanStore } from "./src/store/index.js"
import { createMailCore } from "./src/mailcore/index.js"
import { createProofRunner, createProverClient, type ProofRunner } from "./src/prove/index.js"
import { silentReporter } from "./src/scan/events.js"
import { createSandboxDepositor } from "./src/chain/sandboxDepositor.js"
import type { SignedWebhook } from "./src/pay/payoutAttestation.js"

// `.env.local` first: dotenv keeps the first value it sees, so a local override beats the shared file.
dotenv.config({ path: [".env.local", ".env", "../.env.local", "../.env"] })

const ZERO_ADDRESS = `0x${"0".repeat(64)}`

/** The funding token has to be the transfer's source token, or the leg cannot be exact. */
const fundingMatches = (
  a: { chain: string; currency: string },
  b: { chain: string; currency: string },
): boolean =>
  a.chain.toLowerCase() === b.chain.toLowerCase() &&
  a.currency.toLowerCase() === b.currency.toLowerCase()

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

/** FREEZE=true: mutating handlers 503 with no restart. Reads stay live so an operator can look. */
function freezeGate(frozen: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (frozen && MUTATING_METHODS.has(req.method)) {
      res.status(503).json({ error: "service frozen" })
      return
    }
    next()
  }
}

/** One Bridge event about one transfer, as the ledger kept it. */
export interface PayoutTrailEntry {
  eventId: string
  transferId: string
  state: string
  attestation: Attestation | null
  /** Why the event did not attest its own payout. Null when it did. */
  reason: string | null
}

/**
 * What each Bridge transfer is for, and what Bridge has since signed about it.
 *
 * In memory: a restart costs the attestation trail, never the money, and Bridge stays the system of
 * record. Readable because an attestation nobody can read back proves nothing — the escrow's payout
 * binding is exactly this record's `ibanHash`. A later refusal never erases a statement that
 * verified, so the two readings are kept apart.
 */
export interface PayoutTrail extends PayoutLedger {
  remember(entry: {
    tenantId: string
    transferId: string
    intentId: string
    destination: PayoutDestination
    amount: string
  }): Promise<void>
  /** Who the transfer is for, and every delivery about it that verified, oldest first. */
  deliveries(transferId: string): Promise<TransferDeliveries | null>
  /** The last event about this transfer, verified or refused. */
  lastEvent(transferId: string): PayoutTrailEntry | null
  /** The last statement that verified. */
  attestation(transferId: string): Attestation | null
}

/** A page proves over one of these, so a transfer keeps a few rather than only the last. */
const MAX_DELIVERIES_PER_TRANSFER = 20

export interface TransferDeliveries {
  tenantId: string
  intentId: string
  /** Unix seconds this service first recorded the transfer: the age fallback when Bridge stamps none. */
  createdAt: number
  signed: SignedWebhook[]
}

export function createPayoutTrail(): PayoutTrail {
  const payouts = new Map<
    string,
    {
      tenantId: string
      intentId: string
      destination: PayoutDestination
      amount: string
      rememberedAt: number
    }
  >()
  const signed = new Map<string, SignedWebhook[]>()
  const delivered = new Set<string>()
  const events = new Map<string, PayoutTrailEntry>()
  const attested = new Map<string, Attestation>()

  return {
    async remember(entry) {
      const held = payouts.get(entry.transferId)
      // A redelivery of the same transfer keeps its first sighting: the age is the transfer's, not
      // this record's.
      payouts.set(entry.transferId, {
        ...entry,
        rememberedAt: held?.rememberedAt ?? Math.floor(Date.now() / 1000),
      })
    },
    async payout(transferId) {
      return payouts.get(transferId) ?? null
    },
    async record(entry) {
      if (delivered.has(entry.eventId)) return
      delivered.add(entry.eventId)
      const kept = [...(signed.get(entry.transferId) ?? []), entry.webhook]
      signed.set(entry.transferId, kept.slice(-MAX_DELIVERIES_PER_TRANSFER))
      events.set(entry.transferId, entry)
      if (entry.attestation) attested.set(entry.transferId, entry.attestation)
    },
    async deliveries(transferId) {
      const payout = payouts.get(transferId)
      if (!payout) return null
      return {
        tenantId: payout.tenantId,
        intentId: payout.intentId,
        createdAt: payout.rememberedAt,
        signed: signed.get(transferId) ?? [],
      }
    },
    lastEvent: (transferId) => events.get(transferId) ?? null,
    attestation: (transferId) => attested.get(transferId) ?? null,
  }
}

/**
 * Each bank-route burn, by intent. In memory like the trail above: the burn is on L2 and the
 * release on L1, so a restart costs the poll view and never the money.
 */
export function createFundingLedger(): FundingLedger {
  const entries = new Map<string, FundedIntent>()
  const key = (tenantId: string, intentId: string) => `${tenantId}/${intentId}`
  return {
    async put(entry) {
      entries.set(key(entry.intent.invoice.tenantId, entry.intent.id), entry)
    },
    async get(tenantId, intentId) {
      return entries.get(key(tenantId, intentId)) ?? null
    },
  }
}

/**
 * Pricing while no exact-output router is reachable.
 *
 * It answers the question a router would — what the payer is debited for the invoiced total — at a
 * flat 1% over it, so a confirmation shows a genuine debit-versus-receive spread. It is not a
 * price: nothing here has seen a pool. `createApp` withholds it entirely once a chain is
 * configured, because a made-up number offered against a live pool is worse than a refusal.
 */
export function fixedRateQuoter(): SettlementRoute {
  return {
    async quote(intent) {
      // The invoiced total in settlement-token base units.
      const [whole, frac = ""] = intent.amount.split(".")
      const d = intent.settlementToken.decimals
      const out = BigInt(whole + frac.padEnd(d, "0").slice(0, d))
      const now = Math.floor(Date.now() / 1000)
      return {
        // 1% over the exact output: the buffer the payer authorises and mostly gets back.
        quotedInput: String((out * 101n) / 100n),
        quotedAt: now,
        deadline: now + 900,
      }
    },
  }
}

export interface AppDeps {
  config: InvoiceScannerConfig
  pool: Pool
  /** How the scan lane gets a Gmail access token: the only credential surface it needs. */
  tokens: GmailTokenService
}

/** Mount seam for the scan and digest routers, so wiring them needs no edit here. */
export type RouterFactory = (deps: AppDeps) => Record<string, Router>

/** A seam an end-to-end run supplies because it cannot hold the credential behind it. */
export interface AppOverrides {
  /**
   * The mailbox. A Gmail refresh token is the one credential a run cannot have, and both lanes that
   * read mail — the scan loop, and a proof re-fetching its message — take the mailbox from here.
   */
  mailbox?: MailboxReader
}

export async function createApp(
  config: InvoiceScannerConfig,
  mountExtra?: RouterFactory,
  overrides: AppOverrides = {},
): Promise<{
  app: Express
  tokens: GmailTokenService
  /** What Bridge has signed about each transfer this service created. */
  payouts: PayoutTrail
  /** Each bank-route burn, and whether L1 has released it. */
  fundings: FundingLedger
  /** Minted handoffs: what a payer's wallet reads to pay an invoice escrow itself. */
  handoffs: HandoffStore
  /** The background proof queue, and the proofs it is still holding. */
  proofs: ProofRunner
  shutdown: () => Promise<void>
}> {
  const app: Express = express()
  // CloudFront → ALB → here, as in account-service: trust both hops so client IPs are the viewer's.
  app.set("trust proxy", 2)
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", ...CREDENTIAL_HEADERS],
      optionsSuccessStatus: 204,
    }),
  )
  // In memory on purpose, like everything else here: a link is a pointer to an on-chain escrow, so
  // a restart costs a re-send and never the money.
  const links = new Map<string, ClaimRecord>()
  const claims = {
    put: async (record: ClaimRecord) => void links.set(record.link.intentId, record),
    claimRecord: async (intentId: string) => links.get(intentId) ?? null,
  }

  const payouts = createPayoutTrail()
  const fundings = createFundingLedger()
  const handoffs = createHandoffStore()

  // Ahead of express.json, and before the freeze gate reads a body: a webhook signature is over the
  // bytes Bridge sent, so nothing may parse and re-serialise them first.
  app.use(
    "/webhooks",
    createWebhookRouter({ publicKey: config.bridge?.webhookPublicKey ?? null, ledger: payouts }),
  )

  // A filed message carries its whole RFC 822 body, base64: a PDF invoice runs to a few hundred
  // kilobytes of it, and the parser that reads it first is this one.
  app.use(express.json({ limit: "4mb" }))

  // Ahead of the freeze gate: a payee reading a claim page and minting a challenge writes nothing,
  // and a kill-switch that stranded already-funded escrows would be the wrong kind of safe.
  app.use(createClaimRouter({ lookup: claims }))

  // Same reasoning, and a stronger case: the payer's wallet holds no tenant credential at all, so
  // the handoff token is the whole credential. Reporting a transaction the wallet already sent is
  // bookkeeping about money that has moved, which a kill-switch has no business stranding either.
  app.use(createHandoffRouter({ store: handoffs }))

  app.use(freezeGate(config.freeze))

  const { l2NodeUrl, proverAuthToken } = config

  // The one depositor there is: a sandbox account behind the served profile. Boot fails loudly
  // when it cannot be wired, because a depositor that is half there funds nothing.
  const depositor = config.sandboxDepositor
    ? await createSandboxDepositor(config.sandboxDepositor, config.walletOrigin)
    : null

  // Which lanes are live, in the words an operator needs. Every "off" below is a path that answers
  // something other than what a reader of the design would expect, so none of them is silent.
  const lanes = {
    settlement: l2NodeUrl
      ? `withheld — ${l2NodeUrl} is configured and no exact-output router is wired`
      : "fixed-rate stub, 1% over the invoiced total",
    escrow: depositor
      ? depositor.describe()
      : "unwired — no depositor, so paying to a wallet answers 503",
    payouts: config.bridge
      ? `bridge ${config.bridge.baseUrl}, funded from ${config.bridge.source.currency} on ${config.bridge.source.chain}`
      : "off — INVOICE_SCANNER_BRIDGE_API_KEY unset, so every invoice takes the wallet route",
    webhooks: config.bridge ? "verifying" : "refusing — no bridge webhook key",
    funding: !config.bridge
      ? "off — no payout provider to fund"
      : config.settlementEscrow
      ? `unwired — INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY ${config.settlementEscrow.factory} is ` +
        "configured and nothing here funds or settles an escrow yet; the plain withdrawal is the one leg"
      : !depositor
      ? "unwired — no funding chain, so a deposit address is answered and left unfunded"
      : fundingMatches(depositor.funding.source, config.bridge.source)
      ? `L2->L1 withdrawal of ${depositor.token.symbol} from ${depositor.payer}, standing for ` +
        `${depositor.funding.source.currency} on ${depositor.funding.source.chain}`
      : `unwired — the depositor's token stands for ${depositor.funding.source.currency} on ` +
        `${depositor.funding.source.chain}, transfers fund in ${config.bridge.source.currency} on ` +
        `${config.bridge.source.chain}`,
    supplierBook: "none — a bank account that changed between invoices cannot be detected",
    proving: `queued to ${config.proverUrl}${proverAuthToken ? "" : ", no bearer token"}`,
  }

  if (!config.bridge) {
    console.warn(
      "[boot] bank payouts are off: an invoice that prints a remittance block still takes the " +
        "wallet route, and /webhooks/bridge refuses every delivery.",
    )
  }
  if (l2NodeUrl) {
    console.warn(`[boot] settlement quoting is withheld: ${lanes.settlement}.`)
  }

  if (config.bridge && !lanes.funding.startsWith("L2->L1")) {
    console.warn(`[boot] bank payouts are not funded from here: ${lanes.funding}.`)
  }

  const pool = createPool()
  const oauth = new GoogleOAuthClient(config.google)
  const tokens = new GmailTokenService(oauth, new PgTokenStore(pool, config.tokenEncryptionKey))

  app.use("/auth", createAuthRouter({ config, oauth, tokens }))

  const invoices = new PgInvoiceStore(pool)
  // A single-mailbox deployment has exactly one tenant, and it is named in config. Without the row
  // every route answers "unknown tenant" and the mailbox can never be connected.
  await invoices.upsertTenant({ id: config.mailbox.tenant, mailbox: config.mailbox.address })
  // Every gated request signs under the tenant's registered key. Until one is registered the gate
  // answers 503, so a deployment with no key refuses rather than opens.
  const gate = {
    testMode: config.IS_TEST_MODE,
    verifiers: [new TenantKeyVerifier(invoices)],
    tenants: invoices,
  }
  app.use("/tenants", createCredentialRouter({ config, store: invoices }))

  // One Gmail client for both lanes: the scan loop reads the mailbox, and a proof re-fetches the
  // one message it needs at prove time. Neither keeps a body.
  const gmail: MailboxReader =
    overrides.mailbox ??
    new GmailClient({
      tenantId: config.mailbox.tenant,
      getAccessToken: (tenantId) => tokens.accessToken(tenantId),
      budget: new RateBudget(),
      userId: config.mailbox.address,
    })
  const mail = createMailCore()

  const proofs = createProofRunner({
    store: invoices,
    messages: gmail,
    mail,
    prover: createProverClient({
      baseUrl: config.proverUrl,
      ...(proverAuthToken ? { authToken: proverAuthToken } : {}),
    }),
  })
  // Picks up whatever a previous process left mid-proof before anything new is queued.
  await proofs.start()

  app.use(
    "/tenants",
    createInvoiceRouter({
      store: invoices,
      query: config.scan.query,
      gate,
      mail,
      scanner: createMailboxScanner({
        reader: gmail,
        mail,
        store: createScanStore(pool),
        config: config.scan,
        report: silentReporter,
      }),
      prover: proofs,
    }),
  )

  app.use(
    "/tenants",
    createPayRouter({
      store: invoices,
      gate,
      // The sandbox has one token, so every currency settles in it and the payer funds in it.
      tokens: depositor
        ? {
            funding: depositor.token,
            settlement: { USD: depositor.token, EUR: depositor.token, GBP: depositor.token },
          }
        : {
            funding: { address: "0x0", symbol: "USDC", decimals: 6 },
            settlement: {
              USD: { address: "0x0", symbol: "USDC", decimals: 6 },
              EUR: { address: "0x0", symbol: "EURC", decimals: 6 },
              GBP: { address: "0x0", symbol: "GBPC", decimals: 6 },
            },
          },
      payer: depositor?.payer ?? config.mailbox.tenant,
      // Withheld once a chain is configured: the stub prices nothing, and payRouter answers 503
      // for a missing route, which is the refusal to make rather than a number to invent.
      ...(l2NodeUrl ? {} : { route: fixedRateQuoter() }),
      claims,
      handoffs,
      ...(config.bridge
        ? {
            payout: {
              config: {
                customerId: config.bridge.customerId,
                source: config.bridge.source,
                acceptCloseMatch: config.bridge.acceptCloseMatch,
                holderVerificationWaitMs: config.bridge.holderVerificationWaitMs,
                acceptPending: config.bridge.acceptPending,
              },
              // Derived once from the configured PEM: every invoice escrow's address commits to it.
              bridgeKeyHash: BigInt(bridgeKeyHash(config.bridge.webhookPublicKey)),
              transferFreshnessSeconds: config.bridge.transferFreshnessSeconds,
              bridge: new HttpBridgeApi({
                apiKey: config.bridge.apiKey,
                customerId: config.bridge.customerId,
                baseUrl: config.bridge.baseUrl,
                logRequests: config.bridge.logRequests,
              }),
              // No supplier book yet: only invoices that print a complete remittance block take
              // the bank route, and every other one falls back to the wallet route. `knownIbans`
              // is always empty, so an account that changed between invoices reads as unchanged.
              suppliers: { supplier: async () => ({ fallback: {}, knownIbans: [] }) },
              remember: payouts.remember,
              deliveries: payouts.deliveries,
              ...(depositor && fundingMatches(depositor.funding.source, config.bridge.source)
                ? { funding: { chain: depositor.funding, ledger: fundings } }
                : {}),
            },
          }
        : {}),
      escrow: {
        // The served profile's registries when a depositor is wired. Placeholders otherwise, and
        // harmless: paying answers 503, so no escrow is ever funded against them.
        binding: depositor?.binding ?? {
          proofRegistry: ZERO_ADDRESS,
          oidcKeyRegistry: ZERO_ADDRESS,
        },
        // The origin this service answers on. The OAuth redirect URI is the one config value
        // already pinned to it byte for byte, so a link cannot point where the service is not.
        claimOrigin: new URL(config.google.redirectUri).origin,
        walletOrigin: config.walletOrigin,
        windowSeconds: 30 * 24 * 60 * 60,
        // No `chain`: the claim window closes on the L2 clock, so paying answers 503 until a node
        // is wired. Quoting needs none and works.
        ...(depositor ? { chain: depositor.chain, invoicePay: depositor.invoicePay } : {}),
      },
    }),
  )

  // The payee has replied. Their own domain's signature says where the money goes: the wallet the
  // challenge names, or the bank account the signed body carries.
  app.use(
    "/tenants",
    createSettleRouter({
      gate,
      lookup: claims,
      ...(config.bridge
        ? {
            payout: {
              config: {
                customerId: config.bridge.customerId,
                source: config.bridge.source,
                acceptCloseMatch: config.bridge.acceptCloseMatch,
                holderVerificationWaitMs: config.bridge.holderVerificationWaitMs,
                acceptPending: config.bridge.acceptPending,
              },
              bridge: new HttpBridgeApi({
                apiKey: config.bridge.apiKey,
                customerId: config.bridge.customerId,
                baseUrl: config.bridge.baseUrl,
                logRequests: config.bridge.logRequests,
              }),
            },
          }
        : {}),
    }),
  )

  // The digest is the only surface anyone looks at, so it ships with the service rather than as a
  // second app to run. Payment moves it into the wallet later.
  app.get("/", (_req, res) =>
    res.sendFile(new URL("./public/index.html", import.meta.url).pathname),
  )

  for (const [path, router] of Object.entries(mountExtra?.({ config, pool, tokens }) ?? {})) {
    app.use(path, router)
  }

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      testMode: config.IS_TEST_MODE,
      frozen: config.freeze,
      mailbox: config.mailbox.address,
      tenant: config.mailbox.tenant,
      lanes,
    })
  })

  return {
    app,
    tokens,
    payouts,
    fundings,
    handoffs,
    proofs,
    shutdown: async () => {
      await proofs.stop()
      await depositor?.stop()
      await pool.end()
    },
  }
}

/**
 * On a deployed tier, pull DATABASE_URL + INVOICE_SCANNER_* from SSM into process.env before
 * loadConfig() reads them. No-op locally and in tests, so createApp(config) stays SSM-free.
 */
export async function loadTierSecrets(): Promise<void> {
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "invoice-scanner",
    })
  }
}

/** Boot from env and listen. `main` below and the sandbox runner (`scripts/sandbox.ts`) both call it. */
export async function serve(): Promise<void> {
  console.log("=".repeat(60))
  console.log("Obsidion invoice-scanner")
  console.log("=".repeat(60))

  await loadTierSecrets()
  const config = loadConfig()
  const { app, shutdown } = await createApp(config)

  app.listen(config.port, () => {
    const tenant = config.mailbox.tenant
    console.log(`\nServer listening on http://localhost:${config.port}`)
    console.log(`  Mailbox: ${config.mailbox.address} (tenant ${tenant})`)
    console.log(`  Query: ${config.scan.query}`)
    console.log(`  Test mode: ${config.IS_TEST_MODE}`)
    console.log("\nEndpoints:")
    console.log("  GET  /health          (which lanes are live)")
    console.log("  GET  /auth/google/start")
    console.log("  GET  /auth/google/callback")
    console.log("  GET  /auth/status")
    console.log("  POST /auth/revoke")
    console.log("  GET  /            (digest UI)")
    console.log(`  GET  /tenants/${tenant}/digest`)
    console.log(`  POST /tenants/${tenant}/scan`)
    console.log(`  POST /tenants/${tenant}/invoices/:messageId/pay`)
    console.log(`  GET  /tenants/${tenant}/intents/:intentId   (bank route: the funding leg)`)
    console.log(`  POST /tenants/${tenant}/invoices/:messageId/paid`)
    console.log(
      `  POST /tenants/${tenant}/invoices/:messageId/settle  (both proofs: one transaction)`,
    )
    console.log(
      `  POST /tenants/${tenant}/invoices/:messageId/handoff (both proofs: the wallet sends)`,
    )
    console.log(`  POST /tenants/${tenant}/invoices/:messageId/prove`)
    console.log(`  GET  /tenants/${tenant}/proofs/:jobId`)
    console.log(`  POST /tenants/${tenant}/claims/:intentId/reply`)
    console.log(`  PUT  /tenants/${tenant}/credential   (admin: register the request key)`)
    console.log("  GET  /claim/:intentId")
    console.log("  GET  /handoff/:handoffId          (behind the handoff token)")
    console.log("  POST /webhooks/bridge")
    console.log("\nPress Ctrl+C to stop\n")
  })

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      await shutdown()
      process.exit(0)
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve().catch((error) => {
    console.error(
      "Failed to start invoice-scanner:",
      error instanceof Error ? error.message : error,
    )
    process.exit(1)
  })
}

export default createApp
