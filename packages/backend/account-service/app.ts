/**
 * account-service — the name-claim server.
 *
 * Factory + guarded-main shape (mirrors ens-gateway): createApp(config) returns
 * the app + services + shutdown and never calls listen; main() listens only when
 * run directly. This is what makes it testable by the local-anvil harness.
 *
 * One sub-service: the domain signer, gated by the bootstrap-key credential.
 * Chain-bound config (chain id, Registry, RegistrationController, factories, L1 RPC fallback, and
 * the golden ticket's token, Aztec node and paylink class ids) comes from the config profile named
 * by CONFIG_PROFILE_URL (src/profileBoot.ts); the rest is env.
 */

import express, { type Express, type NextFunction, type Request, type Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { randomUUID } from "node:crypto"
import { pathToFileURL } from "url"
import type { Address, Hex } from "viem"
import { createArtifactCatalog } from "@obsidion/config-client"
import { ELIGIBILITY_ROOT } from "@obsidion/core/constants"

import {
  fingerprintUrl,
  safeErrorDetail,
  structuredLogRecord,
} from "@obsidion/service-runtime/logging"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { loadConfig, type AccountServiceConfig } from "./src/config.js"
import { resolveProfileConfig, type ResolvedProfileConfig } from "./src/profileBoot.js"
import { createLimiterPool, createPool, type Pool } from "./src/db/pool.js"
import { PgRateLimitStore } from "./src/gating/PgRateLimitStore.js"
import {
  CREDENTIAL_HEADERS,
  type CredentialContext,
  type CredentialVerifier,
} from "./src/gating/credential.js"
import { BootstrapKeyCredential } from "./src/gating/bootstrapKeyCredential.js"
import { PgClaimStore } from "./src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "./src/stores/PgNamePolicyStore.js"
import { PgGoldenTicketStore } from "./src/stores/PgGoldenTicketStore.js"
import { aztecNodeChain } from "./src/goldenTicket/verifier.js"
import { IdentityHasher, INSECURE_TEST_PEPPER } from "./src/stores/identityHash.js"
import { OperatorSigner } from "./src/signers/OperatorSigner.js"
import { DomainService } from "./src/services/domain/domain_service.js"
import { domainConfigFrom } from "./src/services/domain/config.js"
import {
  createEligibilityLeavesRouter,
  pastUserLeaves,
  pastUserList,
  pastUserLookup,
  pastUserRoot,
} from "./src/eligibility/leaves.js"
import { createDomainRouter } from "./src/services/domain/router.js"
import { createPastUserRouter } from "./src/eligibility/router.js"
import { PgEligibilityClaimStore } from "./src/eligibility/PgEligibilityClaimStore.js"
import { createPastUserLinksRouter } from "./src/eligibility/links.js"
import { PgPastUserLinkStore } from "./src/eligibility/PgPastUserLinkStore.js"
import { createLimiters, viewerKey } from "./src/gating/rateLimiting.js"
import { PgInviteStore } from "./src/invites/PgInviteStore.js"
import { createInviteRouter } from "./src/invites/router.js"
import { DepositReceiptIssuer } from "./src/depositReceipts/issuer.js"
import { PgDepositReceiptStore } from "./src/depositReceipts/PgDepositReceiptStore.js"
import { createDepositReceiptRouter } from "./src/depositReceipts/router.js"
import { INVITE_CREDIT_INTERVAL_MS, runInviteCreditPass } from "./src/invites/creditPass.js"
import { HttpError } from "./src/httpError.js"

import {
  createAccountNamedReader,
  createL1PublicClient,
  createNameRegisteredReader,
  createSweepSimulator,
  createTermsConsumedReader,
} from "./src/clients.js"
import { freezeGate } from "./src/gating/freeze.js"

dotenv.config()

const RETENTION_SWEEP_INTERVAL_MS = 600_000

/** Closed route vocabulary: anything else collapses, so a future path parameter cannot leak. */
const ACCOUNT_ROUTES = new Set([
  "/domain/info",
  "/domain/available",
  "/domain/draw",
  "/domain/account",
  "/domain/sign",
  "/domain/reservation",
  "/domain/golden-ticket",
  "/domain/deposit-receipt",
  "/domain/eligibility/leaves",
  "/domain/eligibility/links",
  "/domain/invite",
  "/domain/invite/attribute",
  "/domain/invite/status",
  "/domain/eligibility/claim",
  "/domain/eligibility/grant",
  "/domain/eligibility/link",
])

function safeAccountRoute(path: string): string {
  const normalized = path.toLowerCase()
  return ACCOUNT_ROUTES.has(normalized) ? normalized : "/domain/*"
}

/**
 * One record per `/domain` request, written when the response finishes.
 *
 * Nothing is read from the request body. This middleware runs ahead of both the schema validation
 * and the credential gate, so every body field here is unvalidated caller input: logging one would
 * put an arbitrary attacker-chosen string — newlines and all — into a log group whose metric
 * filters match on `$.event`.
 */
export function createAccountServiceRequestLog(identityHasher: IdentityHasher) {
  return function accountServiceRequestLog(req: Request, res: Response, next: NextFunction): void {
    if (!/^\/domain(\/|$)/i.test(req.path)) {
      next()
      return
    }

    const started = Date.now()
    const requestId = randomUUID()
    const route = safeAccountRoute(req.path)
    res.setHeader("X-Request-ID", requestId)
    res.once("finish", () => {
      const status = res.statusCode
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info"
      const credentialSubject = (req as Request & CredentialContext).credentialSubject
      const line = JSON.stringify(
        structuredLogRecord({
          level,
          service: "account-service",
          environment: process.env.OBSIDION_TIER,
          event: "http.request.completed",
          request_id: requestId,
          // The gate sets this only after re-deriving the subject from the verified credential.
          // Keep it useful for correlation without exposing the raw, enumerable L1 address.
          credential_subject_digest: credentialSubject
            ? identityHasher
                .hash("request-log:credential-subject", Buffer.from(credentialSubject))
                .toString("hex")
            : undefined,
          route,
          method: req.method,
          status,
          duration_ms: Date.now() - started,
          outcome: status >= 500 ? "failed" : status >= 400 ? "refused" : "succeeded",
        }),
      )
      if (level === "error") console.error(line)
      else if (level === "warn") console.warn(line)
      else console.log(line)
    })
    next()
  }
}

export interface AccountServiceDeps {
  /** The ledger and limiter pools; by default each is a pg pool from DATABASE_URL. A test host passes its own. */
  pools?: { ledger: Pool; limiter: Pool }
}

export async function createApp(
  config: AccountServiceConfig,
  deps: AccountServiceDeps = {},
): Promise<{
  app: Express
  domainService: DomainService | null
  shutdown: () => Promise<void>
}> {
  const app: Express = express()
  // Identity columns and the request-log correlation field share one pepper but use distinct
  // domain-separation labels. Test mode has no configured pepper, so a fixed one keeps dev hashes
  // stable across restarts (in-window replay depends on it).
  const identityHasher = new IdentityHasher(
    config.IS_TEST_MODE ? INSECURE_TEST_PEPPER : config.rateLimitPepper,
  )
  // CloudFront → ALB → here: trust both hops so express-rate-limit keys on the viewer IP.
  // Safe only while the ALB refuses traffic that bypassed the distribution (x-origin-verify +
  // cloudfront-origins prefix list); without that, X-Forwarded-For would be forgeable.
  app.set("trust proxy", 2)
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", ...CREDENTIAL_HEADERS],
      // Browsers can only read whitelisted response headers; Retry-After drives client backoff
      // and X-Request-ID is the handle a user can quote to support.
      exposedHeaders: ["Retry-After", "X-Request-ID"],
      optionsSuccessStatus: 204,
    }),
  )
  // Install the completion log before the body parser so malformed JSON still receives a request
  // id and emits its terminal 400 record. The logger never reads the untrusted request body.
  app.use(createAccountServiceRequestLog(identityHasher))
  app.use(express.json())
  app.use((_req, res, next) => {
    res.locals.testMode = config.IS_TEST_MODE
    next()
  })
  // Emergency freeze ahead of every router: mutating handlers 503, GET/info stays live.
  app.use(freezeGate(config.freeze))

  const pool = deps.pools?.ledger ?? createPool()
  // Limiter counters live in Postgres so replicas share one budget, on their own pool so that
  // per-request write volume cannot queue ahead of the ledgers. Under IS_TEST_MODE the limiters
  // are pass-throughs and the store is never touched.
  const limiterPool = deps.pools?.limiter ?? createLimiterPool()
  const rateLimitStore = config.IS_TEST_MODE
    ? null
    : new PgRateLimitStore({ pool: limiterPool, pepper: config.rateLimitPepper })
  // Frozen means every retention sweep pauses, limiter counters included — the kill switch
  // preserves evidence, and a carve-out would make that claim false.
  if (!config.freeze) rateLimitStore?.startCleanup()
  const limiters = createLimiters(rateLimitStore, config.IS_TEST_MODE, config.trustedProxyToken)
  const claimStore = new PgClaimStore(pool, identityHasher)
  const namePolicyStore = new PgNamePolicyStore(pool)
  // Built whether or not tickets are accepted: a redeemed ticket keeps binding its holder's
  // reduced grant after the route is unmounted.
  const goldenTicketStore = new PgGoldenTicketStore(pool)
  const inviteStore = new PgInviteStore(pool, identityHasher)
  const depositReceiptStore = new PgDepositReceiptStore(pool, {
    limit: config.depositReceiptLimit,
    holdSeconds: config.depositReceiptHoldSeconds,
  })
  let inviteeRegistered: ((subject: string) => Promise<boolean>) | undefined

  // The sole credential this tier accepts: a bootstrap-key signature over the request preimage.
  const credentialVerifiers: CredentialVerifier[] = config.acceptedCredentials.map(
    () => new BootstrapKeyCredential(),
  )
  const gateDeps = { testMode: config.IS_TEST_MODE, verifiers: credentialVerifiers }

  // The domain signer needs the chain clock even on this domain-only service (see
  // DomainService.chainNow).
  const publicClient = config.l1RpcUrl
    ? createL1PublicClient(config.l1RpcUrl, config.chainId)
    : null

  let domainService: DomainService | null = null
  let eligibilityRoot: Hex = ELIGIBILITY_ROOT
  if (config.enabledServices.includes("domain")) {
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "domainOwner",
      privateKey: config.domainOwnerPrivateKey,
      kmsKeyArn: config.domainOwnerKmsKeyArn,
    })
    // Sign deadlines against chain time when an L1 client exists (see DomainService.chainNow).
    const chainNow = publicClient
      ? async () => Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp)
      : undefined
    // The terms ledger releases a lapsed reduced grant only once the controller shows its nonce
    // unspent; without this read it keeps every lapsed grant charged.
    const termsConsumed =
      publicClient && config.registrationController
        ? createTermsConsumedReader(publicClient, config.registrationController)
        : undefined
    const nameRegistered = publicClient
      ? createNameRegisteredReader(publicClient, config.registry)
      : undefined
    domainService = new DomainService(
      domainConfigFrom(config),
      signer,
      claimStore,
      namePolicyStore,
      chainNow,
      goldenTicketStore,
      termsConsumed,
      nameRegistered,
    )
    if (publicClient && chainNow && nameRegistered && config.registrationSIPAFactory) {
      const issuer = new DepositReceiptIssuer({
        chainId: config.chainId,
        registry: config.registry,
        signer,
        store: depositReceiptStore,
        chainNow,
        sweepRuns: createSweepSimulator(publicClient, config.registrationSIPAFactory),
        nameRegistered,
      })
      app.use("/domain", createDepositReceiptRouter(limiters.onboardingRequests, issuer))
    }
    const pastUsers = new URL("./data/eligibility/zkmoney-addresses.txt", import.meta.url)
    // Dev only: extra wallets to test the past-user flow with. Never set on a deployed stack; it
    // replaces the pinned root with the root of the extended list.
    const extraPastUsers = (process.env.ELIGIBILITY_EXTRA_ADDRESSES ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean)
    if (extraPastUsers.length > 0) {
      eligibilityRoot = await pastUserRoot(
        await pastUserLeaves(await pastUserList(pastUsers, extraPastUsers)),
      )
      console.warn(
        `[eligibility] ${extraPastUsers.length} extra past-user address(es); root ${eligibilityRoot}`,
      )
    }
    app.use("/domain", createEligibilityLeavesRouter(pastUsers, extraPastUsers))
    const listed = pastUserLookup(() => pastUserList(pastUsers, extraPastUsers))
    const linkViewerIp = viewerKey(config.trustedProxyToken, false)
    const pastUserLinks =
      config.pastUserLinkKey && new PgPastUserLinkStore(pool, config.pastUserLinkKey)
    app.use("/domain", createPastUserLinksRouter(limiters.pastUserLinks, pastUserLinks))
    app.use(
      "/domain",
      createDomainRouter(
        domainService,
        gateDeps,
        limiters,
        config.goldenTicket && {
          config: config.goldenTicket,
          store: goldenTicketStore,
          chain: aztecNodeChain(config.goldenTicket.nodeUrl, config.goldenTicket.nodeApiKey),
          reviewedClassIds: config.goldenTicket.artifactManifest
            ? createArtifactCatalog(config.goldenTicket.artifactManifest).classIds
            : async () => [],
        },
      ),
    )
    const service = domainService
    const accountNamed = publicClient && createAccountNamedReader(publicClient, config.registry)
    inviteeRegistered = async (subject) => {
      if (!accountNamed) throw new HttpError(503, "name registry unavailable")
      return accountNamed(service.predictAccount(subject as Address))
    }
    app.use(
      "/domain",
      createInviteRouter(inviteStore, gateDeps, limiters, inviteeRegistered, config.freeze),
    )
    app.use(
      "/domain",
      createPastUserRouter(gateDeps, limiters.pastUser, {
        root: eligibilityRoot,
        store: new PgEligibilityClaimStore(pool),
        mintGrant: (nameHash, nullifier) => service.mintEarnedGrant(nameHash, nullifier),
        assertGrantable: (nameHash) => service.assertGrantable(nameHash),
        revokeGrant: (nameHash, nullifier) => service.revokeEarnedGrant(nameHash, nullifier),
        holdsGrant: (nameHash, nullifier) => service.holdsEarnedGrant(nameHash, nullifier),
        listed,
        links: pastUserLinks,
        claimLinkViewer: rateLimitStore
          ? (req, client) =>
              rateLimitStore.claim(
                "past-user-link-assignment",
                linkViewerIp(req),
                24 * 60 * 60 * 1000,
                client,
              )
          : undefined,
      }),
    )
  }

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      enabledServices: config.enabledServices,
      testMode: config.IS_TEST_MODE,
      ...(domainService ? { domainOwner: domainService.domainOwner } : {}),
    })
  })

  // Identity-row retention: one sweep pass drops past-deadline claims and lapsed name
  // reservations. Not started under FREEZE — an incident investigation must not race a timer
  // deleting the rows that distinguish legitimate claims from forged ones.
  let retentionTimer: NodeJS.Timeout | undefined
  let inviteCreditTimer: NodeJS.Timeout | undefined
  let inviteCreditPass: Promise<unknown> | undefined
  if (!config.freeze) {
    const sweep = (label: string, run: () => Promise<unknown>) =>
      run().catch((err) =>
        console.error(
          JSON.stringify(
            structuredLogRecord({
              level: "error",
              service: "account-service",
              environment: process.env.OBSIDION_TIER,
              event: "retention.sweep.failed",
              sweep: label,
              error: safeErrorDetail(err),
            }),
          ),
        ),
      )
    // Batches until one comes back empty, so a burst of unused draws cannot outrun the sweep;
    // the pass cap bounds one tick.
    const drain = async (batch: () => Promise<number>, passes = 50) => {
      let total = 0
      for (let i = 0; i < passes; i++) {
        const n = await batch()
        total += n
        if (n === 0) break
      }
      return total
    }
    retentionTimer = setInterval(() => {
      void sweep("domain-claims", () => claimStore.cleanupExpired())
      void sweep("name-reservations", () => namePolicyStore.cleanupExpiredReservations())
      void sweep("drawn-names", () => drain(() => namePolicyStore.deleteExpiredDrawnGrants()))
      void sweep("deposit-receipts", () => depositReceiptStore.cleanupExpired())
    }, RETENTION_SWEEP_INTERVAL_MS)
    retentionTimer.unref()
    const registered = inviteeRegistered
    if (registered) {
      // One pass at a time: a slow registry read must not stack passes over the same invitees.
      inviteCreditTimer = setInterval(() => {
        inviteCreditPass ??= sweep("invite-credit", () =>
          runInviteCreditPass(inviteStore, registered),
        ).finally(() => (inviteCreditPass = undefined))
      }, INVITE_CREDIT_INTERVAL_MS)
      inviteCreditTimer.unref()
    }
  }

  const shutdown = async () => {
    // Timers first, pools last: anything still holding a client when the pools end would reject
    // on a closed pool.
    if (retentionTimer) clearInterval(retentionTimer)
    if (inviteCreditTimer) clearInterval(inviteCreditTimer)
    await inviteCreditPass
    await rateLimitStore?.shutdown()
    await Promise.all([pool.end(), limiterPool.end()])
  }

  return { app, domainService, shutdown }
}

/**
 * On the deployed tier, pull DATABASE_URL + OXIDE_ACCOUNT_* from SSM into
 * process.env before loadConfig() reads them. No-op locally and in tests
 * (OBSIDION_TIER unset, or OBSIDION_SECRETS_SOURCE=env), so createApp(config)
 * stays SSM-free.
 */
export async function loadTierSecrets(load = loadSecretsIntoEnv): Promise<void> {
  if (process.env.OBSIDION_TIER) {
    await load({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "account-service",
    })
  }
}

export function configResolvedEvent(
  config: AccountServiceConfig,
  provenance: ResolvedProfileConfig["provenance"],
) {
  return {
    event: "account-service.config.resolved",
    ...provenance,
    chainId: config.chainId.toString(),
    l1Rpc: fingerprintUrl(config.l1RpcUrl),
    l1RpcSource: config.l1RpcSource,
    registry: config.registry,
    registrationController: config.registrationController,
    registrationSIPAFactory: config.registrationSIPAFactory,
    goldenTicketToken: config.goldenTicket?.token,
    goldenTicketNode: config.goldenTicket && fingerprintUrl(config.goldenTicket.nodeUrl),
    goldenTicketClassIds: config.goldenTicket?.classIds,
  }
}

export async function resolveBootConfig(
  env: NodeJS.ProcessEnv = process.env,
  deps: Parameters<typeof resolveProfileConfig>[1] = {},
): Promise<{ config: AccountServiceConfig; provenance: ResolvedProfileConfig["provenance"] }> {
  if (!env.CONFIG_PROFILE_URL) {
    throw new Error(
      "CONFIG_PROFILE_URL is required — the account-service boots from a config profile and has " +
        "no other address source",
    )
  }
  const resolved = await resolveProfileConfig(env, deps)
  return { config: loadConfig(resolved), provenance: resolved.provenance }
}

async function main() {
  console.log("=".repeat(60))
  console.log("Obsidion account-service")
  console.log("=".repeat(60))

  await loadTierSecrets()
  const { config, provenance } = await resolveBootConfig()
  console.log(JSON.stringify(configResolvedEvent(config, provenance)))
  const { app, domainService, shutdown } = await createApp(config)

  app.listen(config.port, () => {
    console.log(`\nServer listening on http://localhost:${config.port}`)
    console.log(`  Enabled: ${config.enabledServices.join(", ")}`)
    console.log(`  Test mode: ${config.IS_TEST_MODE}`)
    if (domainService) {
      console.log(`  Registry: ${domainService.registry}`)
      console.log(`  Chain ID: ${domainService.chainId}`)
      console.log(`  domainOwner: ${domainService.domainOwner}`)
    }
    console.log("\nEndpoints:")
    console.log("  GET  /health")
    if (domainService) {
      console.log("  GET  /domain/info")
      console.log("  GET  /domain/available")
      console.log("  POST /domain/sign")
      console.log("  POST /domain/reservation")
      if (config.registrationSIPAFactory) console.log("  POST /domain/deposit-receipt")
    }
    console.log("\nPress Ctrl+C to stop\n")
  })

  process.on("SIGINT", async () => {
    await shutdown()
    process.exit(0)
  })
  process.on("SIGTERM", async () => {
    await shutdown()
    process.exit(0)
  })
}

// safeErrorDetail is defence in depth for the boot log: any library that embeds a request URL in
// an error would otherwise put the keyed SSM endpoint into CloudWatch the first time it fails.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(
      JSON.stringify(
        structuredLogRecord({
          level: "error",
          service: "account-service",
          environment: process.env.OBSIDION_TIER,
          event: "service.boot.failed",
          error: safeErrorDetail(error),
        }),
      ),
    )
    process.exit(1)
  })
}

export default createApp
