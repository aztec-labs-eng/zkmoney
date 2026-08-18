/**
 * account-service — L1 ERC-4337 onboarding operator (DESIGN.md §3.5).
 *
 * Factory + guarded-main shape (mirrors ens-gateway): createApp(config) returns
 * the app + services + shutdown and never calls listen; main() listens only when
 * run directly. This is what makes it testable by the local-anvil harness.
 *
 * Sub-services mount per config.enabledServices (plan D3): the domain signer (a2)
 * and the paymaster + bundler (a1), the latter served by Pimlico in production or
 * by the self-hosted dev mode on anvil/sandbox (see src/config.ts).
 */

import express, { type Express, type NextFunction, type Request, type Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { createHash } from "node:crypto"
import { pathToFileURL } from "url"

import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { loadConfig, type AccountServiceConfig } from "./src/config.js"
import { resolveProfileConfig, type ResolvedProfileConfig } from "./src/profileBoot.js"
import { createLimiterPool, createPool } from "./src/db/pool.js"
import { PgRateLimitStore } from "./src/gating/PgRateLimitStore.js"
import { PgAppAttestStore } from "./src/stores/PgAppAttestStore.js"
import { PgXSessionStore } from "./src/stores/PgXSessionStore.js"
import { CREDENTIAL_HEADERS, type CredentialVerifier } from "./src/gating/credential.js"
import { AppAttestCredential } from "./src/gating/appAttestCredential.js"
import { XSessionCredential } from "./src/gating/xSessionCredential.js"
import { XAuthService } from "./src/services/xauth/x_auth_service.js"
import { HttpXApi } from "./src/services/xauth/x_api.js"
import { createXAuthRouter } from "./src/services/xauth/router.js"
import { PgClaimStore } from "./src/stores/PgClaimStore.js"
import { IdentityHasher, INSECURE_TEST_PEPPER } from "./src/stores/identityHash.js"
import { PgSponsorshipQuotaStore } from "./src/stores/PgSponsorshipQuotaStore.js"
import { OperatorSigner } from "./src/signers/OperatorSigner.js"
import { DomainService } from "./src/services/domain/domain_service.js"
import { domainConfigFrom } from "./src/services/domain/config.js"
import { createDomainRouter } from "./src/services/domain/router.js"
import {
  createPaymasterService,
  type PaymasterService,
} from "./src/services/paymaster/paymaster_service.js"
import { createPaymasterRouter, type QuotaConfig } from "./src/services/paymaster/router.js"
import { createSettleRetryRunner } from "./src/services/paymaster/settleRetry.js"
import {
  createBundlerService,
  type BundlerService,
} from "./src/services/bundler/bundler_service.js"
import { createBundlerRouter } from "./src/services/bundler/router.js"
import { createLimiters } from "./src/gating/rateLimiting.js"
import { createAttestRouter } from "./src/services/attest/router.js"
import type { OpAllowlistConfig } from "./src/services/opAllowlist.js"

import { createL1PublicClient } from "./src/clients.js"
import { hasP256Precompile } from "./src/preflight.js"
import { freezeGate } from "./src/gating/freeze.js"
import { AppAttestVerifier } from "./src/gating/AppAttestVerifier.js"

dotenv.config({ path: [".env", "../.env"] })

const RETENTION_SWEEP_INTERVAL_MS = 600_000

function accountServiceRequestLog(req: Request, res: Response, next: NextFunction): void {
  if (!/^\/(attest|domain|paymaster|bundler)(\/|$)/.test(req.path)) {
    next()
    return
  }

  const started = Date.now()
  const body = req.body as Record<string, unknown> | undefined
  const userOp = body?.userOp as Record<string, unknown> | undefined
  console.log("[account-service] request", {
    method: req.method,
    path: req.path,
    testMode: res.locals?.testMode,
    keyId: typeof body?.keyId === "string" ? body.keyId : undefined,
    nameHash: body?.nameHash,
    userAddress: body?.userAddress,
    userOpSender: userOp?.sender,
    userOpNonce: userOp?.nonce,
  })
  res.on("finish", () => {
    console.log("[account-service] response", {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Date.now() - started,
    })
  })
  next()
}

export async function createApp(config: AccountServiceConfig): Promise<{
  app: Express
  domainService: DomainService | null
  paymasterService: PaymasterService | null
  bundlerService: BundlerService | null
  shutdown: () => Promise<void>
}> {
  const app: Express = express()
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
      // Browsers can only read whitelisted response headers; Retry-After drives client backoff.
      exposedHeaders: ["Retry-After"],
      optionsSuccessStatus: 204,
    }),
  )
  app.use(express.json())
  app.use((req, res, next) => {
    res.locals.testMode = config.IS_TEST_MODE
    next()
  })
  app.use(accountServiceRequestLog)
  // Emergency freeze ahead of every router: mutating handlers 503, GET/info stays live.
  app.use(freezeGate(config.freeze))

  const pool = createPool()
  // Limiter counters live in Postgres so replicas share one budget, on their own pool so that
  // per-request write volume cannot queue ahead of the ledgers. Under IS_TEST_MODE the limiters
  // are pass-throughs and the store is never touched.
  const limiterPool = createLimiterPool()
  const rateLimitStore = config.IS_TEST_MODE
    ? null
    : new PgRateLimitStore({ pool: limiterPool, pepper: config.rateLimitPepper })
  // Frozen means every retention sweep pauses, limiter counters included — the kill switch
  // preserves evidence, and a carve-out would make that claim false.
  if (!config.freeze) rateLimitStore?.startCleanup()
  const limiters = createLimiters(rateLimitStore, config.IS_TEST_MODE)
  const appAttestStore = new PgAppAttestStore(pool)
  // Identity columns store keyed digests; test mode has no configured pepper, so a fixed one
  // keeps dev hashes stable across restarts (in-window replay depends on it).
  const identityHasher = new IdentityHasher(
    config.IS_TEST_MODE ? INSECURE_TEST_PEPPER : config.rateLimitPepper,
  )
  const claimStore = new PgClaimStore(pool, identityHasher)
  const quotaStore = new PgSponsorshipQuotaStore(pool, identityHasher)

  // Production assertion verifier (cert-chain / OID / P-256 assertion), ported
  // from ens-gateway. Under IS_TEST_MODE the gate is a pass-through; outside test
  // mode every mutating endpoint enforces a real App-Attest assertion.
  const verifier = new AppAttestVerifier(config.IS_TEST_MODE, appAttestStore)

  // The credentials this tier accepts, in match order. iOS carries App Attest; browsers cannot, so
  // a web-serving tier also accepts an X session. Both resolve their own subject, so running both
  // never lets one weaken the other.
  const xSessionStore = new PgXSessionStore(pool)
  const credentialVerifiers: CredentialVerifier[] = config.acceptedCredentials.map((kind) =>
    kind === "app-attest"
      ? new AppAttestCredential(verifier, appAttestStore)
      : new XSessionCredential(xSessionStore),
  )
  const gateDeps = { testMode: config.IS_TEST_MODE, verifiers: credentialVerifiers }

  // Device-key registration: verifies an Apple attestation, then stores the key.
  app.use("/attest", createAttestRouter(verifier, appAttestStore, config, limiters))

  // X sign-in: how a browser acquires a credential, the counterpart to /attest for a device.
  if (config.enabledServices.includes("xauth")) {
    if (!config.xAuth) throw new Error("xauth enabled without X config")
    if (!config.ensDomain) throw new Error("xauth enabled without an ensDomain (profile/manifest)")
    const xAuthService = new XAuthService(new HttpXApi(config.xAuth), xSessionStore, config.xAuth, {
      hasher: identityHasher,
      ensDomain: config.ensDomain,
    })
    app.use("/xauth", createXAuthRouter(xAuthService, config.IS_TEST_MODE, limiters))
  }

  // Any deployment with an L1 RPC configured gets a client: a1 (paymaster/bundler) validates
  // ops against L1, and the domain signer needs the chain clock even on a domain-only tier.
  const needsL1 = config.enabledServices.some((s) => s === "paymaster" || s === "bundler")
  const publicClient = config.l1RpcUrl
    ? createL1PublicClient(config.l1RpcUrl, config.chainId)
    : null

  // Fail closed if the L1 chain lacks the P-256 precompile — every WebAuthn
  // validation would otherwise OOG and strand onboarding with an opaque AA23.
  // a1-only: the domain signer reads nothing but timestamps, so a domain-only
  // tier must boot on chains without EIP-7951.
  // viem embeds the full transport URL in an RPC error's message, cause and stack. On a deployed
  // tier that URL is the keyed SSM endpoint, so the original must not escape to the boot log.
  let hasPrecompile = true
  if (needsL1 && publicClient) {
    try {
      hasPrecompile = await hasP256Precompile(publicClient)
    } catch (e) {
      throw new Error(
        `L1 preflight failed against ${redactRpcUrl(config.l1RpcUrl)}: ${(e as Error).name}. ` +
          `The endpoint is unreachable or is not answering eth_call.`,
      )
    }
  }
  if (needsL1 && publicClient && !hasPrecompile) {
    throw new Error(
      `the configured L1 RPC's chain has no P-256 precompile at 0x100 — onboarding would ` +
        `revert with 'AA23 reverted' (out-of-gas in WebAuthn validation). The target chain must have ` +
        `EIP-7951 active (mainnet/Sepolia post-Osaka; anvil needs '--odyssey').`,
    )
  }

  let domainService: DomainService | null = null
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
    domainService = new DomainService(domainConfigFrom(config), signer, claimStore, chainNow)
    app.use("/domain", createDomainRouter(domainService, gateDeps, limiters, identityHasher))
  }

  // The op allowlist both a1 routers enforce: only onboarding-shaped ops get sponsored,
  // whoever pays (Pimlico policy or the dev paymaster's deposit).
  const allowlist: OpAllowlistConfig | null =
    needsL1 && config.factory ? { registry: config.registry, factory: config.factory } : null

  const settleRetry = createSettleRetryRunner()

  let paymasterService: PaymasterService | null = null
  if (config.enabledServices.includes("paymaster")) {
    if (!publicClient || !allowlist) {
      throw new Error("paymaster service requires an L1 RPC and factory — the profile supplies both")
    }
    paymasterService = createPaymasterService(config, publicClient)
    // A max of 0 means the operator deliberately disabled the ledger (config.ts refuses that
    // on a deployed tier without an explicit override).
    const quota: QuotaConfig =
      config.sponsorshipQuotaMax > 0
        ? {
            store: quotaStore,
            max: config.sponsorshipQuotaMax,
            windowSeconds: config.sponsorshipQuotaWindowSeconds,
          }
        : null
    app.use(
      "/paymaster",
      createPaymasterRouter(paymasterService, allowlist, gateDeps, quota, {
        limiters,
        settleRetry,
      }),
    )
  }

  let bundlerService: BundlerService | null = null
  if (config.enabledServices.includes("bundler")) {
    if (!publicClient || !allowlist) {
      throw new Error("bundler service requires an L1 RPC and factory — the profile supplies both")
    }
    bundlerService = createBundlerService(config, publicClient)
    app.use("/bundler", createBundlerRouter(bundlerService, allowlist, gateDeps, limiters))
  }

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      enabledServices: config.enabledServices,
      testMode: config.IS_TEST_MODE,
      ...(config.enabledServices.includes("paymaster") || config.enabledServices.includes("bundler")
        ? { sponsorMode: config.pimlico ? "pimlico" : "self" }
        : {}),
      ...(domainService ? { domainOwner: domainService.domainOwner } : {}),
    })
  })

  // Identity-row retention: one sweep pass drops lapsed sessions/handshakes, past-deadline
  // claims, and past-window quota slots. Not started under FREEZE — an incident investigation
  // must not race a timer deleting the rows that distinguish legitimate claims from forged ones.
  let retentionTimer: NodeJS.Timeout | undefined
  if (!config.freeze) {
    const sweep = (label: string, run: () => Promise<unknown>) =>
      run().catch((err) => console.error(`[retention] ${label} sweep failed:`, err))
    retentionTimer = setInterval(() => {
      void sweep("x-session", () => xSessionStore.cleanupExpired())
      void sweep("domain-claims", () => claimStore.cleanupExpired())
      void sweep("sponsorship-quota", () =>
        quotaStore.cleanupExpired(config.sponsorshipQuotaWindowSeconds),
      )
      // Terminalizes slots nothing is still settling, so they stop being re-ownable.
      void sweep("sponsorship-settle", () => quotaStore.settleAbandoned())
    }, RETENTION_SWEEP_INTERVAL_MS)
    retentionTimer.unref()
  }

  const shutdown = async () => {
    // Timers first, then outstanding settle writes, pools last: anything still holding a client
    // when the pools end would reject on a closed pool. The drain is capped, so a stalled write
    // cannot hold SIGTERM past the container stop grace.
    if (retentionTimer) clearInterval(retentionTimer)
    await settleRetry.drain()
    await rateLimitStore?.shutdown()
    await Promise.all([pool.end(), limiterPool.end()])
  }

  return { app, domainService, paymasterService, bundlerService, shutdown }
}

/**
 * On the deployed tier, pull DATABASE_URL + OXIDE_ACCOUNT_* from SSM into
 * process.env before loadConfig() reads them. No-op locally and in tests
 * (OBSIDION_TIER unset, or OBSIDION_SECRETS_SOURCE=env), so createApp(config)
 * stays SSM-free. Same boot pattern as oidc-jwk-cron.
 */
export async function loadTierSecrets(): Promise<void> {
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "account-service",
    })
  }
}

/**
 * The record of what config this process is actually running on.
 *
 * Config is resolved once at boot and never refreshed, so this line is the standing answer to
 * "which Registry is it enforcing" — the question that took days to answer the last time a tier was
 * pointed at the wrong deployment. Shape is fixed so it can be alerted on and diffed between two
 * deployments; `chainId` is a bigint, which JSON.stringify throws on rather than serializing.
 */
/**
 * Host plus a short digest of the whole URL.
 *
 * Keyed providers carry the API key in the path or query, and on a deployed tier this URL comes
 * from SSM — logging it verbatim would publish the credential to CloudWatch on every boot. The host
 * answers "which provider", and the digest distinguishes two keys on the same host across
 * deployments without disclosing either.
 */
function redactRpcUrl(url: string | undefined): string {
  if (!url) return "(unset)"
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 8)
  try {
    return `${new URL(url).host} (${digest})`
  } catch {
    // Not parseable: never fall back to the raw value.
    return `(unparseable) (${digest})`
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
    l1Rpc: redactRpcUrl(config.l1RpcUrl),
    // A funded operator's keyed endpoint arrives via env; the profile's is a public node. A wiped
    // env value silently lands on "profile", so the boot log has to say which side won.
    l1RpcSource: config.l1RpcSource,
    registry: config.registry,
    factory: config.factory,
    ensDomain: config.ensDomain,
  }
}

/**
 * The profile is the only boot source: CONFIG_PROFILE_URL names the document — the same switch
 * both wallets require — and a boot without one refuses rather than falling back to anything.
 */
export async function resolveBootConfig(
  env: NodeJS.ProcessEnv = process.env,
  deps: { fetchImpl?: typeof fetch } = {},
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
    if (
      config.enabledServices.includes("paymaster") ||
      config.enabledServices.includes("bundler")
    ) {
      console.log(`  Sponsor mode: ${config.pimlico ? "pimlico" : "self"}`)
      console.log(
        `  Sponsorship quota: ${
          config.sponsorshipQuotaMax > 0
            ? `${config.sponsorshipQuotaMax} per subject / ${config.sponsorshipQuotaWindowSeconds}s`
            : "DISABLED"
        }`,
      )
    }
    if (domainService) {
      console.log(`  Registry: ${domainService.registry}`)
      console.log(`  Chain ID: ${domainService.chainId}`)
      console.log(`  domainOwner: ${domainService.domainOwner}`)
    }
    console.log("\nEndpoints:")
    console.log("  GET  /health")
    if (domainService) {
      console.log("  GET  /domain/info")
      console.log("  POST /domain/sign")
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

/**
 * Defence in depth for the boot log. Named sinks are sanitized where they are thrown; this catches
 * the ones nobody has thought of, because any library that embeds a request URL in an error will
 * put the keyed SSM endpoint into CloudWatch the first time it fails.
 */
export function scrubUrls(text: string): string {
  // Biased toward confidentiality over fidelity: the run stops only at whitespace, a double quote or a backtick, so a
  // trailing `)` or `,` is absorbed rather than ending the match. Ending on punctuation is what
  // leaves `b?key=SECRET` behind when a URL contains a paren or sits inside brackets. `ws`/`wss`
  // are included because a keyed websocket endpoint is the same credential.
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"`]+/gi, (url) =>
    redactRpcUrl(url.replace(/['").,;\]}]+$/, "")),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    console.error("Failed to start account-service:", scrubUrls(detail))
    process.exit(1)
  })
}

export default createApp
