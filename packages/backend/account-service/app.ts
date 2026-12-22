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
import { INVITE_CREDIT_INTERVAL_MS, runInviteCreditPass } from "./src/invites/creditPass.js"
import { HttpError } from "./src/httpError.js"

import {
  createAccountNamedReader,
  createL1PublicClient,
  createNameRegisteredReader,
  createTermsConsumedReader,
} from "./src/clients.js"
import { freezeGate } from "./src/gating/freeze.js"

dotenv.config()

const RETENTION_SWEEP_INTERVAL_MS = 600_000

const ACCOUNT_ROUTES = new Set([
  "/domain/info",
  "/domain/available",
  "/domain/draw",
  "/domain/account",
  "/domain/sign",
  "/domain/reservation",
  "/domain/golden-ticket",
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
  const identityHasher = new IdentityHasher(
    config.IS_TEST_MODE ? INSECURE_TEST_PEPPER : config.rateLimitPepper,
  )
  app.set("trust proxy", 2)
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", ...CREDENTIAL_HEADERS],
      exposedHeaders: ["Retry-After", "X-Request-ID"],
      optionsSuccessStatus: 204,
    }),
  )
  app.use(createAccountServiceRequestLog(identityHasher))
  app.use(express.json())
  app.use((_req, res, next) => {
    res.locals.testMode = config.IS_TEST_MODE
    next()
  })
  app.use(freezeGate(config.freeze))

  const pool = deps.pools?.ledger ?? createPool()
  const limiterPool = deps.pools?.limiter ?? createLimiterPool()
  const rateLimitStore = config.IS_TEST_MODE
    ? null
    : new PgRateLimitStore({ pool: limiterPool, pepper: config.rateLimitPepper })
  if (!config.freeze) rateLimitStore?.startCleanup()
  const limiters = createLimiters(rateLimitStore, config.IS_TEST_MODE, config.trustedProxyToken)
  const claimStore = new PgClaimStore(pool, identityHasher)
  const namePolicyStore = new PgNamePolicyStore(pool)
  const goldenTicketStore = new PgGoldenTicketStore(pool)
  const inviteStore = new PgInviteStore(pool, identityHasher)
  let inviteeRegistered: ((subject: string) => Promise<boolean>) | undefined

  const credentialVerifiers: CredentialVerifier[] = config.acceptedCredentials.map(
    () => new BootstrapKeyCredential(),
  )
  const gateDeps = { testMode: config.IS_TEST_MODE, verifiers: credentialVerifiers }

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
    const chainNow = publicClient
      ? async () => Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp)
      : undefined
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
    const pastUsers = new URL("./data/eligibility/zkmoney-addresses.txt", import.meta.url)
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
    }, RETENTION_SWEEP_INTERVAL_MS)
    retentionTimer.unref()
    const registered = inviteeRegistered
    if (registered) {
      inviteCreditTimer = setInterval(() => {
        inviteCreditPass ??= sweep("invite-credit", () =>
          runInviteCreditPass(inviteStore, registered),
        ).finally(() => (inviteCreditPass = undefined))
      }, INVITE_CREDIT_INTERVAL_MS)
      inviteCreditTimer.unref()
    }
  }

  const shutdown = async () => {
    if (retentionTimer) clearInterval(retentionTimer)
    if (inviteCreditTimer) clearInterval(inviteCreditTimer)
    await inviteCreditPass
    await rateLimitStore?.shutdown()
    await Promise.all([pool.end(), limiterPool.end()])
  }

  return { app, domainService, shutdown }
}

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
