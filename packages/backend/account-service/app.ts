/**
 * account-service — L1 ERC-4337 onboarding operator (DESIGN.md §3.5).
 *
 * Factory + guarded-main shape (mirrors ens-gateway): createApp(config) returns
 * the app + services + shutdown and never calls listen; main() listens only when
 * run directly. This is what makes it testable by the local-anvil harness.
 *
 * Sub-services mount per config.enabledServices (plan D3). Only the standalone
 * domain-signer (a2) is implemented today; paymaster + bundler (a1) are deferred
 * behind Q1.
 */

import express, { type Express, type NextFunction, type Request, type Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import pg from "pg"
import type { Address, LocalAccount, PublicClient, WalletClient } from "viem"
import { pathToFileURL } from "url"

import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { loadConfig, type AccountServiceConfig } from "./src/config.js"
import { createPool } from "./src/db/pool.js"
import { createDriverLease, withAccountLock } from "./src/db/advisoryLock.js"
import { PgAppAttestStore } from "./src/stores/PgAppAttestStore.js"
import { PgXSessionStore } from "./src/stores/PgXSessionStore.js"
import type { CredentialVerifier } from "./src/gating/credential.js"
import { AppAttestCredential } from "./src/gating/appAttestCredential.js"
import { XSessionCredential } from "./src/gating/xSessionCredential.js"
import { XAuthService } from "./src/services/xauth/x_auth_service.js"
import { HttpXApi } from "./src/services/xauth/x_api.js"
import { createXAuthRouter } from "./src/services/xauth/router.js"
import { PgClaimStore } from "./src/stores/PgClaimStore.js"
import { PgInflightStore } from "./src/stores/PgInflightStore.js"
import { OperatorSigner } from "./src/signers/OperatorSigner.js"
import { DomainService } from "./src/services/domain/domain_service.js"
import { domainConfigFrom } from "./src/services/domain/config.js"
import { createDomainRouter } from "./src/services/domain/router.js"
import { PaymasterService } from "./src/services/paymaster/paymaster_service.js"
import { paymasterConfigFrom } from "./src/services/paymaster/config.js"
import { createPaymasterRouter } from "./src/services/paymaster/router.js"
import { BundlerService } from "./src/services/bundler/bundler_service.js"
import { bundlerConfigFrom } from "./src/services/bundler/config.js"
import { createBundlerRouter } from "./src/services/bundler/router.js"
import { RegistrationDriver } from "./src/services/bundler/registration_driver.js"
import { createDriverL1 } from "./src/services/bundler/driver_l1.js"
import { createAttestRouter } from "./src/services/attest/router.js"
import { getPaymasterDeposit } from "@oxide/l1-contracts"

import {
  ENTRYPOINT,
  createBundlerWalletClient,
  createL1PublicClient,
  l1BlockTimestampSeconds,
} from "./src/clients.js"
import {
  hasP256Precompile,
  isBundlerAllowlisted,
  paymasterSignerMatches,
  readPaymasterSigner,
} from "./src/preflight.js"
import { createGasGate, type GasGate } from "./src/gasGate.js"
import { freezeGate } from "./src/gating/freeze.js"
import { OperatorMonitor, thresholdsFromOps } from "./src/funding/operatorMonitor.js"
import { AppAttestVerifier } from "./src/gating/AppAttestVerifier.js"

dotenv.config({ path: [".env", "../.env"] })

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
    bootstrap: body?.bootstrap,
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


/** How often the lease-holder sweeps the journal for work other tasks accepted. */
const DRIVER_POLL_MS = 3_000
/** Replacement/cancel bump over the prior pending send (RBF minimum is +10%). */
const DRIVER_BUMP_PCT = 25
/** A submitted send unmined this long is re-priced (RBF) rather than left to strand until drive_until. */
const DRIVER_REPLACE_AFTER_SEC = 45

interface DriverRuntime {
  stop: () => Promise<void>
  /**
   * False once this task held the lease and then lost it (its connection dropped), or its
   * acquisition errored — the submitter is dead while HTTP would keep journaling work. `/health`
   * fails on it so the orchestrator restarts the task; a fresh boot re-acquires and reconciles.
   * A task still BLOCKED waiting for the lease behind another holder stays healthy.
   */
  healthy: () => boolean
}

/**
 * Start the single L1 submitter. The lease is taken on a DEDICATED connection and acquisition runs
 * in the BACKGROUND: an incoming task blocks there until the draining task releases, and HTTP
 * readiness must never wait on that. Until the lease is held nothing is submitted — work still
 * accumulates in the journal, and this driver picks it up the moment it wins the lease.
 */
async function startRegistrationDriver(deps: {
  config: AccountServiceConfig
  inflight: PgInflightStore
  publicClient: PublicClient
  walletClient: WalletClient
  account: LocalAccount
  bundlerEOA: Address
  gasGate: GasGate | null
}): Promise<DriverRuntime> {
  const leaseClient = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await leaseClient.connect()
  const lease = createDriverLease(leaseClient)

  const driver = new RegistrationDriver(
    deps.inflight,
    lease,
    createDriverL1({
      publicClient: deps.publicClient,
      walletClient: deps.walletClient,
      account: deps.account,
      bundlerEOA: deps.bundlerEOA,
      factory: deps.config.factory as Address,
      beneficiary: deps.bundlerEOA,
      chainId: deps.config.chainId,
      feeFloors: deps.config.feeFloors,
      gasCaps: deps.config.gasCaps,
    }),
    {
      bumpPct: DRIVER_BUMP_PCT,
      feeCaps: {
        maxFeePerGas: deps.config.gasCaps.maxFeePerGas,
        maxPriorityFeePerGas: deps.config.gasCaps.maxPriorityFeePerGas,
      },
      replaceAfterSec: DRIVER_REPLACE_AFTER_SEC,
    },
    undefined,
    deps.gasGate,
  )

  let timer: ReturnType<typeof setInterval> | null = null
  let acquireFailed = false
  void (async () => {
    try {
      await lease.acquire()
    } catch (err) {
      acquireFailed = true
      console.error("[driver] lease acquisition failed; this task will not submit", err)
      return
    }
    // Whatever was in flight when the previous holder died gets rebroadcast or replaced first.
    // Only the LEASE gates driving: a task that holds it but never polls submits nothing, so a
    // failed sweep is logged and the loop starts anyway — it re-drives every open row regardless.
    await driver.reconcile().catch((err) => console.error("[driver] boot reconcile failed", err))
    // driveOnce swallows its own failures; this is the backstop. An interval callback that lets a
    // rejection escape is an unhandled rejection, which ends the PROCESS — a transient RPC timeout
    // must never be able to take the whole service down.
    timer = setInterval(
      () => void driver.driveOnce().catch((err) => console.error("[driver] tick rejected", err)),
      DRIVER_POLL_MS,
    )
  })()

  return {
    // A dropped lease latches `lost`; a graceful stop ends the connection (also latching it), but
    // health is only read while serving, so post-stop `lost` never matters.
    healthy: () => !(lease.lost || acquireFailed),
    stop: async () => {
      if (timer) clearInterval(timer)
      // End the connection rather than unlocking first. A task that is still BLOCKED waiting for
      // the lease has a pending pg_advisory_lock on this connection, and an unlock would queue
      // behind it and never return — hanging shutdown. Ending the session drops the lock (that is
      // what session-scoped means) and aborts the pending acquire.
      await leaseClient.end().catch(() => undefined)
    },
  }
}

export async function createApp(config: AccountServiceConfig): Promise<{
  app: Express
  domainService: DomainService | null
  paymasterService: PaymasterService | null
  bundlerService: BundlerService | null
  operatorMonitor: OperatorMonitor | null
  shutdown: () => Promise<void>
}> {
  const app: Express = express()
  // Trust exactly one proxy hop so express-rate-limit reads the real client IP.
  app.set("trust proxy", 1)
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "x-app-attest-assertion"],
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
  const appAttestStore = new PgAppAttestStore(pool)
  const claimStore = new PgClaimStore(pool)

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
  app.use("/attest", createAttestRouter(verifier, appAttestStore, config))

  // X sign-in: how a browser acquires a credential, the counterpart to /attest for a device.
  if (config.enabledServices.includes("xauth")) {
    if (!config.xAuth) throw new Error("xauth enabled without X config")
    const xAuthService = new XAuthService(new HttpXApi(config.xAuth), xSessionStore, config.xAuth)
    app.use("/xauth", createXAuthRouter(xAuthService, config.IS_TEST_MODE))
  }

  // a1 (paymaster/bundler) need an L1 public client; a2 (domain-only) does not.
  const needsL1 = config.enabledServices.some((s) => s === "paymaster" || s === "bundler")
  const publicClient =
    needsL1 && config.l1RpcUrl ? createL1PublicClient(config.l1RpcUrl, config.chainId) : null

  // Fail closed if the L1 chain lacks the P-256 precompile — every WebAuthn
  // validation would otherwise OOG and strand onboarding with an opaque AA23.
  if (publicClient && !(await hasP256Precompile(publicClient))) {
    throw new Error(
      `the L1 chain at OXIDE_ACCOUNT_L1_RPC_URL has no P-256 precompile at 0x100 — onboarding would ` +
        `revert with 'AA23 reverted' (out-of-gas in WebAuthn validation). The target chain must have ` +
        `EIP-7951 active (mainnet/Sepolia post-Osaka; anvil needs '--odyssey').`,
    )
  }

  // One gate for the whole service, so the routes and the driver hold on the same reading of the
  // same block. A domain-only tier has no L1 client — and nothing to sponsor — so it has no gate.
  const gasGate = publicClient
    ? createGasGate({
        publicClient,
        ceilingWei: config.gasGate.maxBaseFeeWei,
        retryAfterSec: config.gasGate.retryAfterSec,
      })
    : null

  let domainService: DomainService | null = null
  if (config.enabledServices.includes("domain")) {
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "domainOwner",
      privateKey: config.domainOwnerPrivateKey,
      kmsKeyArn: config.domainOwnerKmsKeyArn,
    })
    // Sign deadlines against chain time when an L1 client exists (see DomainService.chainNow).
    const chainNow = publicClient ? () => l1BlockTimestampSeconds(publicClient) : undefined
    domainService = new DomainService(domainConfigFrom(config), signer, claimStore, chainNow)
    app.use("/domain", createDomainRouter(domainService, gateDeps, gasGate))
  }

  let paymasterService: PaymasterService | null = null
  if (config.enabledServices.includes("paymaster")) {
    if (!publicClient) throw new Error("paymaster service requires OXIDE_ACCOUNT_L1_RPC_URL")
    const paymasterAddr = config.paymaster
    if (!paymasterAddr) throw new Error("paymaster service requires OXIDE_ACCOUNT_PAYMASTER")
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "paymasterSigner",
      privateKey: config.paymasterSignerPrivateKey,
      kmsKeyArn: config.paymasterSignerKmsKeyArn,
    })

    // Fail closed if the deployed paymaster verifies against a different signer than the one
    // we sign with: OxidePaymaster recovers the sponsorship signature and checks it against
    // its on-chain `signer`, so a mismatch reverts every sponsored op at validation. This is
    // an environment-correctness check like the P-256 + bundler-allowlist preflights.
    const onChainSigner = await readPaymasterSigner(publicClient, paymasterAddr)
    if (!paymasterSignerMatches(onChainSigner, signer.address)) {
      throw new Error(
        `OxidePaymaster ${paymasterAddr} verifies sponsorships against ${onChainSigner}, but the service ` +
          `signs with ${signer.address} — every sponsored op would revert at validation. Point ` +
          `OXIDE_ACCOUNT_PAYMASTER_SIGNER_* at the paymaster's signer (or redeploy the paymaster with it).`,
      )
    }

    paymasterService = new PaymasterService(paymasterConfigFrom(config), signer, claimStore, publicClient)
    app.use("/paymaster", createPaymasterRouter(paymasterService, gateDeps, gasGate))
  }

  let bundlerService: BundlerService | null = null
  let driverRuntime: DriverRuntime | null = null
  if (config.enabledServices.includes("bundler")) {
    if (!publicClient || !config.l1RpcUrl) throw new Error("bundler service requires OXIDE_ACCOUNT_L1_RPC_URL")
    const bundlerSigner = await OperatorSigner.fromKeyMaterial({
      label: "bundler",
      privateKey: config.bundlerPrivateKey,
      kmsKeyArn: config.bundlerKmsKeyArn,
    })

    // Fail closed if the bundler EOA isn't allowlisted on the paymaster: OxidePaymaster
    // rejects handleOps whose tx.origin isn't in $allowedBundler, so every sponsored
    // onboarding would otherwise revert at validation. This is an environment-correctness
    // check like the P-256 preflight above — it runs regardless of IS_TEST_MODE; only the
    // local harness opts out (skipBundlerAllowlistPreflight) to boot non-allowlisting paymasters.
    if (
      config.paymaster &&
      !config.skipBundlerAllowlistPreflight &&
      !(await isBundlerAllowlisted(publicClient, config.paymaster, bundlerSigner.address))
    ) {
      throw new Error(
        `bundler EOA ${bundlerSigner.address} is not allowlisted on OxidePaymaster ${config.paymaster} — ` +
          `every sponsored onboarding would revert at validation. Allowlist it via ` +
          `OxidePaymaster.setBundlerAllowed before serving.`,
      )
    }

    const walletClient = createBundlerWalletClient(
      bundlerSigner.localAccount,
      config.l1RpcUrl,
      config.chainId,
      config.feeFloors,
      config.gasCaps,
    )
    const inflight = new PgInflightStore(pool)
    bundlerService = new BundlerService(
      bundlerConfigFrom(config),
      walletClient,
      publicClient,
      bundlerSigner.address,
      withAccountLock(pool),
      inflight,
    )
    app.use(
      "/bundler",
      createBundlerRouter(bundlerService, gateDeps, { asyncEnabled: config.asyncEnabled }, gasGate),
    )

    // The single submitter. HTTP only ever JOURNALS work; this driver — behind a process-lifetime
    // lease, on its own connection — is the one thing that signs and broadcasts from the bundler
    // EOA, so overlapping deploys can never produce two nonce users.
    driverRuntime = await startRegistrationDriver({
      config,
      inflight,
      publicClient,
      walletClient,
      account: bundlerSigner.localAccount,
      bundlerEOA: bundlerSigner.address,
      gasGate,
    })
  }

  // Funding monitor (§4.4): watches the paymaster deposit + bundler EOA. Alarm-only
  // by default — a real top-up funder is out of scope for this slice (origin Q3), so
  // no `topUp` is wired and enabling auto-topup without one stays alarm-only.
  let operatorMonitor: OperatorMonitor | null = null
  if (config.funding.enabled && publicClient && config.paymaster && bundlerService) {
    const paymaster = config.paymaster
    const bundlerEOA = bundlerService.bundlerEOA
    const topUpTargetWei = config.perOpMaxCostWei * BigInt(config.funding.topUpToOps)
    operatorMonitor = new OperatorMonitor({
      accounts: [
        {
          label: "paymasterDeposit",
          read: () => getPaymasterDeposit(publicClient, ENTRYPOINT, paymaster),
          topUpTargetWei,
        },
        {
          label: "bundlerEOA",
          read: () => publicClient.getBalance({ address: bundlerEOA }),
          topUpTargetWei,
        },
      ],
      thresholds: thresholdsFromOps(config.perOpMaxCostWei, {
        warn: config.funding.warnOps,
        page: config.funding.pageOps,
        critical: config.funding.criticalOps,
      }),
      autoTopUp: config.funding.autoTopUp,
      dailyTopUpCapWei: config.funding.dailyTopUpCapWei,
      pollIntervalMs: config.funding.pollIntervalMs,
    })
    operatorMonitor.start()
  }

  app.get("/health", (_req, res) => {
    // A dead submitter (lease lost / acquisition failed) must fail health so the orchestrator
    // restarts the task — otherwise HTTP keeps journaling onboarding work nothing will ever submit.
    const driverDead = driverRuntime !== null && !driverRuntime.healthy()
    res.status(driverDead ? 503 : 200).json({
      status: driverDead ? "degraded" : "ok",
      enabledServices: config.enabledServices,
      testMode: config.IS_TEST_MODE,
      ...(driverDead ? { reason: "registration driver lease lost" } : {}),
      ...(domainService ? { domainOwner: domainService.domainOwner } : {}),
    })
  })

  const shutdown = async () => {
    operatorMonitor?.stop()
    // Release the lease before the pool goes, so the next task's driver unblocks promptly
    // instead of waiting for this connection to time out.
    await driverRuntime?.stop()
    await pool.end()
  }

  return { app, domainService, paymasterService, bundlerService, operatorMonitor, shutdown }
}

/**
 * On the deployed tier, pull DATABASE_URL + OXIDE_ACCOUNT_* from SSM into
 * process.env before loadConfig() reads them. No-op locally and in tests
 * (OBSIDION_TIER unset, or OBSIDION_SECRETS_SOURCE=env), so createApp(config)
 * stays SSM-free. Mirrors packages/backend/email-registry/app.ts.
 */
export async function loadTierSecrets(): Promise<void> {
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "account-service",
    })
  }
}

async function main() {
  console.log("=".repeat(60))
  console.log("Obsidion account-service")
  console.log("=".repeat(60))

  await loadTierSecrets()
  const config = loadConfig()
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start account-service:", error)
    process.exit(1)
  })
}

export default createApp
