/**
 * Load-harness foundation: a hand-assembled account-service, synthetic devices, a loopback Pimlico,
 * and one driver that runs a whole onboarding through the real gate.
 *
 * The app is assembled here rather than by `createApp`, which offers no seam for either
 * substitution: it builds the App-Attest verifier with no opts (the fixture root CA is unreachable
 * through it) and builds a real `PimlicoClient` whenever `config.pimlico` is set (so "stub Pimlico"
 * is unreachable too). The routers take already-built collaborators, which is the seam that exists.
 *
 * Pimlico is faked at the TRANSPORT: a real `PimlicoClient` aimed at a loopback JSON-RPC stub, with
 * the real `PimlicoPaymasterService` and `withReceiptCache(new PimlicoBundlerService(...))` over it.
 * That keeps the two JSON-RPC calls per sponsor, the client's error mapping and the receipt cache
 * inside the measured path, and it counts genuine method names.
 *
 * The gate always runs for real. Under IS_TEST_MODE it is a bare `next()` that stamps no
 * credentialSubject, which leaves both the sponsorship quota and the subject limiter inert — a
 * test-mode run would measure the service with the two bounds under study switched off.
 *
 * The ledger pool is instrumented here because `src/` times whole requests only: `claimSlot` takes
 * a dedicated client and runs BEGIN, the advisory lock and the rest through `client.query`, so
 * acquisition time and per-client statements are where saturation first shows.
 */

import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { monitorEventLoopDelay, performance } from "node:perf_hooks"
import express, { type Express } from "express"
import type { Pool, PoolClient } from "pg"
import {
  type Address,
  type Hex,
  type PublicClient,
  getAddress,
  keccak256,
  toBytes,
  zeroAddress,
} from "viem"
import {
  type PackedUserOperation,
  DUMMY_K1_SIGNATURE,
  buildUserOp,
  encodeAccountInitCode,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeUserSignup,
} from "@oxide/l1-contracts"

import type { AccountServiceConfig } from "../../src/config.js"
import { ENTRYPOINT } from "../../src/clients.js"
import { createLimiterPool, createPool } from "../../src/db/pool.js"
import { AppAttestVerifier } from "../../src/gating/AppAttestVerifier.js"
import { AppAttestCredential, ASSERTION_HEADER } from "../../src/gating/appAttestCredential.js"
import type { CredentialGateOptions } from "../../src/gating/credential.js"
import { PgAppAttestStore } from "../../src/stores/PgAppAttestStore.js"
import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { PgSponsorshipQuotaStore } from "../../src/stores/PgSponsorshipQuotaStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { PimlicoClient } from "../../src/pimlico_client.js"
import { ATTEST_KEY_PREIMAGE, createAttestRouter } from "../../src/services/attest/router.js"
import { DomainService } from "../../src/services/domain/domain_service.js"
import { domainConfigFrom } from "../../src/services/domain/config.js"
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import { PimlicoPaymasterService } from "../../src/services/paymaster/pimlico_paymaster_service.js"
import {
  PAYMASTER_SPONSOR_PREIMAGE,
  createPaymasterRouter,
  sponsorRequestFingerprint,
  type QuotaConfig,
} from "../../src/services/paymaster/router.js"
import {
  createSettleRetryRunner,
  type SettleRetryRunner,
} from "../../src/services/paymaster/settleRetry.js"
import { PimlicoBundlerService } from "../../src/services/bundler/pimlico_bundler_service.js"
import { withReceiptCache } from "../../src/services/bundler/receiptCache.js"
import { BUNDLER_BUNDLE_PREIMAGE, createBundlerRouter } from "../../src/services/bundler/router.js"
import type { OpAllowlistConfig } from "../../src/services/opAllowlist.js"
import { serializeUserOp } from "../../src/services/userOp.js"
import { liveLimiters, resetLimiterCounters } from "../harness/limiters.js"
import { P256_N, hashToScalar, p256R1Key } from "../harness/webauthn.js"
import {
  type TestCredential,
  TEST_AAGUID,
  TEST_APP_ID,
  createTestCredential,
  generateAssertion,
  generateAttestation,
  getTestRootCaPem,
} from "../fixtures/generateAttestFixture.js"

// ── Fixed deployment surface ────────────────────────────────────────────────
// Addresses are compared, never called: the op allowlist matches them literally and no chain is
// reachable from here.

const LOAD_REGISTRY = getAddress(`0x${"12".repeat(20)}`)
const LOAD_FACTORY = getAddress(`0x${"44".repeat(20)}`)
const STUB_PAYMASTER = getAddress(`0x${"77".repeat(20)}`)
/** An anvil dev key. The domainOwner signature is never checked against a chain here. */
const DOMAIN_OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex
/** The edge hop the ALB adds; the viewer sits to its left. */
const EDGE_IP = "198.51.100.7"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── Loopback Pimlico ────────────────────────────────────────────────────────

export interface PimlicoStub {
  url: string
  /** JSON-RPC method name → count. One sponsor is two calls, one bundle is one. */
  calls: Record<string, number>
  totalCalls(): number
  /** Move every op from pending to included; `eth_getUserOperationReceipt` answers null until then. */
  land(): void
  /** Park the sponsor RPC, holding a request in the window between `claimSlot` and `markSponsored`. */
  blockSponsor(): SponsorBlock
  reset(): void
  close(): Promise<void>
}

export interface SponsorBlock {
  /** Resolves once a request is parked in the sponsor RPC. */
  reached: Promise<void>
  /** Answer the parked request and stop parking further ones. */
  release(): void
}

/** A local JSON-RPC endpoint answering the four methods `PimlicoClient` speaks. */
export async function stubPimlicoServer(opts: { latencyMs?: number } = {}): Promise<PimlicoStub> {
  const latencyMs = opts.latencyMs ?? 0
  const calls: Record<string, number> = {}
  let landed = false
  let sponsorBlock: { park: () => void; gate: Promise<void> } | null = null

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString()) as {
        id: number
        method: string
        params: unknown[]
      }
      calls[method] = (calls[method] ?? 0) + 1
      const held = method === "pm_sponsorUserOperation" ? sponsorBlock : null
      const result = stubResult(method, params, landed)
      const body =
        result === undefined
          ? {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `stub: no such method ${method}` },
            }
          : { jsonrpc: "2.0", id, result }
      void (async () => {
        if (latencyMs > 0) await sleep(latencyMs)
        if (held) {
          held.park()
          await held.gate
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(body))
      })()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    totalCalls: () => Object.values(calls).reduce((a, b) => a + b, 0),
    land: () => {
      landed = true
    },
    blockSponsor: () => {
      let park!: () => void
      let open!: () => void
      const reached = new Promise<void>((resolve) => (park = resolve))
      const gate = new Promise<void>((resolve) => (open = resolve))
      sponsorBlock = { park, gate }
      return {
        reached,
        release: () => {
          sponsorBlock = null
          open()
        },
      }
    },
    reset: () => {
      landed = false
      sponsorBlock = null
      for (const key of Object.keys(calls)) delete calls[key]
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** `undefined` means the client asked for a method Pimlico would answer but the stub does not. */
function stubResult(method: string, params: unknown[], landed: boolean): unknown {
  switch (method) {
    case "pimlico_getUserOperationGasPrice":
      return { fast: { maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x5f5e100" } }
    case "pm_sponsorUserOperation":
      return {
        verificationGasLimit: "0x186a0",
        callGasLimit: "0x493e0",
        preVerificationGas: "0xc350",
        paymaster: STUB_PAYMASTER,
        paymasterVerificationGasLimit: "0x186a0",
        paymasterPostOpGasLimit: "0xc350",
        paymasterData: `0x${"ab".repeat(32)}`,
      }
    case "eth_sendUserOperation":
      return keccak256(toBytes(JSON.stringify(params[0])))
    case "eth_getUserOperationReceipt":
      return landed
        ? {
            success: true,
            receipt: { transactionHash: keccak256(toBytes(`landed:${String(params[0])}`)) },
          }
        : null
    default:
      return undefined
  }
}

// ── Fake L1 ─────────────────────────────────────────────────────────────────

export interface L1Calls {
  readContract: number
  getBlock: number
}

/**
 * The EntryPoint's `getUserOpHash` as a pure function of the op, so the driver can compute the
 * value the router will and bind an assertion to it. `signature` is excluded, as the EntryPoint
 * excludes it — the account signs over the hash.
 */
export function fakeUserOpHash(op: PackedUserOperation): Hex {
  const { signature: _signature, ...rest } = op
  const json = JSON.stringify(rest, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value,
  )
  return keccak256(toBytes(json))
}

/**
 * Two behaviours are all the mounted routers reach for: `readContract` for the EntryPoint's
 * `getUserOpHash`, and `getBlock` for the domain service's chain clock. The production cost of
 * both is a network round trip, so the counts are reportable and the durations are not.
 */
function fakePublicClient(calls: L1Calls): PublicClient {
  return {
    async readContract(args: { address: Address; functionName: string; args: readonly unknown[] }) {
      calls.readContract += 1
      if (getAddress(args.address) !== ENTRYPOINT) {
        throw new Error(`fake L1: unexpected contract ${args.address}`)
      }
      if (args.functionName !== "getUserOpHash") {
        throw new Error(`fake L1: unexpected read ${args.functionName}`)
      }
      return fakeUserOpHash(args.args[0] as PackedUserOperation)
    },
    async getBlock() {
      calls.getBlock += 1
      return { timestamp: BigInt(Math.floor(Date.now() / 1000)) }
    },
  } as unknown as PublicClient
}

// ── Ledger-pool instrumentation ─────────────────────────────────────────────

export interface QuerySample {
  label: string
  ms: number
}

export interface PoolMetrics {
  /** `pool.connect()` wait — where ledger-pool exhaustion surfaces first. */
  acquireMs: number[]
  /** Statements on a dedicated client: `claimSlot`'s BEGIN, advisory lock, SELECTs, INSERT, COMMIT. */
  clientQueries: QuerySample[]
  /** Statements straight off the pool: `markSponsored`, `releaseSlot`, `finalize`, the sweeps. */
  poolQueries: QuerySample[]
  /** `pool.waitingCount`, sampled on a timer. */
  waiting: number[]
  reset(): void
  stop(): void
}

/** Pooled clients are recycled; the mark keeps a second `connect` from nesting wrappers. */
const INSTRUMENTED = Symbol("load-harness-instrumented")
const WAITING_SAMPLE_MS = 10

export function instrumentPool(pool: Pool): PoolMetrics {
  const acquireMs: number[] = []
  const clientQueries: QuerySample[] = []
  const poolQueries: QuerySample[] = []
  const waiting: number[] = []

  const target = pool as unknown as Record<string, unknown>
  const originalConnect = pool.connect.bind(pool) as (cb?: unknown) => unknown

  target.connect = (cb?: unknown) => {
    // pg's own `Pool.query` checks a client out through the callback form; that path is accounted
    // by the pool.query wrapper, so only an explicit `connect()` counts as an acquisition here.
    if (typeof cb === "function") return originalConnect(cb)
    return (async () => {
      const started = performance.now()
      const client = (await originalConnect()) as PoolClient
      acquireMs.push(performance.now() - started)
      instrumentQuery(client, clientQueries)
      return client
    })()
  }
  instrumentQuery(pool, poolQueries)

  const sampler = setInterval(() => waiting.push(pool.waitingCount), WAITING_SAMPLE_MS)
  sampler.unref()

  return {
    acquireMs,
    clientQueries,
    poolQueries,
    waiting,
    // In place: the wrappers hold these array references.
    reset: () => {
      acquireMs.length = 0
      clientQueries.length = 0
      poolQueries.length = 0
      waiting.length = 0
    },
    stop: () => clearInterval(sampler),
  }
}

/** Times promise-form queries; the callback form is pg's own plumbing, so it passes straight through. */
function instrumentQuery(target: Pool | PoolClient, sink: QuerySample[]): void {
  const holder = target as unknown as Record<string | symbol, unknown>
  if (holder[INSTRUMENTED]) return
  holder[INSTRUMENTED] = true
  const original = (holder.query as (...args: unknown[]) => unknown).bind(target)
  holder.query = (...args: unknown[]) => {
    if (typeof args[args.length - 1] === "function") return original(...args)
    return record(sink, args[0], () => original(...args) as Promise<unknown>)
  }
}

async function record<T>(sink: QuerySample[], sql: unknown, run: () => Promise<T>): Promise<T> {
  const started = performance.now()
  try {
    return await run()
  } finally {
    sink.push({ label: labelOf(sql), ms: performance.now() - started })
  }
}

function labelOf(sql: unknown): string {
  const text = typeof sql === "string" ? sql : (sql as { text?: string })?.text ?? "?"
  return text.replace(/\s+/g, " ").trim().slice(0, 60)
}

export const mean = (xs: number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

export function percentile(xs: number[], q: number): number {
  if (!xs.length) return 0
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((q / 100) * sorted.length))]
}

export interface EventLoopDelay {
  meanMs: number
  maxMs: number
  p99Ms: number
}

/**
 * The driver shares this process, so its own CPU shows up here. Elevated delay disqualifies a run
 * from binding-resource attribution rather than being corrected for.
 */
export function startEventLoopMonitor(): { stop(): EventLoopDelay } {
  const histogram = monitorEventLoopDelay({ resolution: 10 })
  histogram.enable()
  return {
    stop() {
      histogram.disable()
      return {
        meanMs: histogram.mean / 1e6,
        maxMs: histogram.max / 1e6,
        p99Ms: histogram.percentile(99) / 1e6,
      }
    },
  }
}

// ── Synthetic devices ───────────────────────────────────────────────────────

export interface LoadDevice {
  keyId: string
  attestation: string
  credential: TestCredential
  /** Distinct per device: with `trust proxy` at 2 this is what the per-IP limiter keys on. */
  viewerIp: string
  /** CREATE2 salt in the deploying op's initCode. */
  bootstrap: Address
  /** The account the op onboards, and the address the NameClaim is signed for. */
  account: Address
  nameHash: Hex
  /** Monotonic App-Attest signCount; the gate CASes it, so every assertion must raise it. */
  signCount: number
}

// Per process, so devices minted by different scenarios never share a limiter budget.
let nextViewer = 1

/** 198.18.0.0/15 is the benchmarking range — a device count no test will reach. */
function nextViewerIp(): string {
  const index = nextViewer++
  return `198.18.${(index >> 8) & 0xff}.${index & 0xff}`
}

const syntheticAddress = (label: string): Address =>
  getAddress(`0x${keccak256(toBytes(label)).slice(26)}`)

/** `n` devices with distinct credential keys, and therefore distinct key ids and subjects. */
export function mintSubjects(n: number): Promise<LoadDevice[]> {
  return Promise.all(Array.from({ length: n }, () => mintSubject()))
}

async function mintSubject(): Promise<LoadDevice> {
  const credential = await createTestCredential()
  const { keyId, attestation } = await generateAttestation(ATTEST_KEY_PREIMAGE, { credential })
  return {
    keyId,
    attestation,
    credential,
    viewerIp: nextViewerIp(),
    bootstrap: syntheticAddress(`load-bootstrap:${keyId}`),
    account: syntheticAddress(`load-account:${keyId}`),
    nameHash: keccak256(toBytes(`namehash(load-${keyId}.oxide.eth)`)),
    signCount: 0,
  }
}

// ── The hand-assembled app ──────────────────────────────────────────────────

export interface LoadApp {
  app: Express
  config: AccountServiceConfig
  /** The ledger pool the request path competes for: attest counters, claims, sponsorship quota. */
  ledgerPool: Pool
  limiterPool: Pool
  stores: {
    appAttest: PgAppAttestStore
    claim: PgClaimStore
    quota: PgSponsorshipQuotaStore
  }
  metrics: PoolMetrics
  l1Calls: L1Calls
  /** Drained between files: a retry landing after a TRUNCATE would re-insert the row it settles. */
  settleRetry: SettleRetryRunner
  shutdown(): Promise<void>
}

function loadHarnessConfig(): AccountServiceConfig {
  return {
    port: 0,
    enabledServices: ["domain", "paymaster", "bundler"],
    IS_TEST_MODE: false,
    freeze: false,
    chainId: 31337n,
    registry: LOAD_REGISTRY,
    factory: LOAD_FACTORY,
    domainOwnerPrivateKey: DOMAIN_OWNER_KEY,
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    maxClaimAttempts: 5,
    sponsorshipQuotaMax: 5,
    rateLimitPepper: "test-pepper",
    sponsorshipQuotaWindowSeconds: 86_400,
    paymasterValidityWindowSeconds: 3600,
    paymasterVerificationGasLimit: 100_000n,
    paymasterPostOpGasLimit: 50_000n,
    acceptedCredentials: ["app-attest"],
  }
}

export async function buildLoadApp(stub: PimlicoStub): Promise<LoadApp> {
  const config = loadHarnessConfig()
  // A set `pimlico` is what `createPaymasterService` / `createBundlerService` turn into a real
  // client against the metered API, so its absence is asserted rather than assumed.
  if (config.pimlico !== undefined) throw new Error("load harness config must leave pimlico unset")

  const ledgerPool = createPool()
  const limiterPool = createLimiterPool()
  const metrics = instrumentPool(ledgerPool)
  const limiters = liveLimiters(limiterPool)

  const appAttestStore = new PgAppAttestStore(ledgerPool)
  const hasher = new IdentityHasher(config.rateLimitPepper)
  const claimStore = new PgClaimStore(ledgerPool, hasher)
  const quotaStore = new PgSponsorshipQuotaStore(ledgerPool, hasher)

  const verifier = new AppAttestVerifier(false, appAttestStore, {
    rootCaPem: await getTestRootCaPem(),
    appId: TEST_APP_ID,
    aaguid: TEST_AAGUID,
  })
  const gateDeps: Omit<CredentialGateOptions, "preimage"> = {
    testMode: false,
    verifiers: [new AppAttestCredential(verifier, appAttestStore)],
  }

  const l1Calls: L1Calls = { readContract: 0, getBlock: 0 }
  const publicClient = fakePublicClient(l1Calls)

  const pimlico = new PimlicoClient({ url: stub.url })
  const paymasterService = new PimlicoPaymasterService(pimlico)
  // `createBundlerRouter` does not apply the receipt cache — only `createBundlerService` does, and
  // that is the factory this harness bypasses.
  const bundlerService = withReceiptCache(new PimlicoBundlerService(pimlico, publicClient))

  const signer = await OperatorSigner.fromKeyMaterial({
    label: "domainOwner",
    privateKey: config.domainOwnerPrivateKey,
  })
  const chainNow = async () =>
    Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp)
  const domainService = new DomainService(domainConfigFrom(config), signer, claimStore, chainNow)

  const allowlist: OpAllowlistConfig = { registry: LOAD_REGISTRY, factory: LOAD_FACTORY }
  const quota: QuotaConfig = {
    store: quotaStore,
    max: config.sponsorshipQuotaMax,
    windowSeconds: config.sponsorshipQuotaWindowSeconds,
  }

  const app = express()
  // Without this every synthetic viewer collapses to one `req.ip` and the per-device IP modelling
  // silently fails, throttling the run into an artifact that looks like excellent latency.
  app.set("trust proxy", 2)
  app.use(express.json())
  app.use("/attest", createAttestRouter(verifier, appAttestStore, config, limiters))
  app.use("/domain", createDomainRouter(domainService, gateDeps, limiters))
  const settleRetry = createSettleRetryRunner()
  app.use(
    "/paymaster",
    createPaymasterRouter(paymasterService, allowlist, gateDeps, quota, { limiters, settleRetry }),
  )
  app.use("/bundler", createBundlerRouter(bundlerService, allowlist, gateDeps, limiters))

  return {
    app,
    config,
    ledgerPool,
    limiterPool,
    stores: { appAttest: appAttestStore, claim: claimStore, quota: quotaStore },
    metrics,
    l1Calls,
    settleRetry,
    shutdown: async () => {
      metrics.stop()
      await settleRetry.drain()
      await Promise.all([ledgerPool.end(), limiterPool.end()])
    },
  }
}

export async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Wipe every table a run writes, zero the shared limiter budgets, and clear the counters. */
export async function resetLoadState(load: LoadApp): Promise<void> {
  // Before the truncate: markSponsored upserts, so a straggler would resurrect a row it just wiped.
  await load.settleRetry.drain()
  await load.ledgerPool.query("TRUNCATE app_attest_keys, domain_claims, sponsorship_quota")
  await resetLimiterCounters(load.limiterPool)
  limiterRefusals.count = 0
  load.l1Calls.readContract = 0
  load.l1Calls.getBlock = 0
  load.metrics.reset()
}

// ── The driver ──────────────────────────────────────────────────────────────

/**
 * Every limiter refusal the harness saw. A 429 silently truncates a run into a rate-limit
 * artifact, so scenarios assert this stays zero.
 */
export const limiterRefusals = { count: 0 }

export interface HttpResult {
  status: number
  headers: Headers
  body: any
}

export async function postJson(
  base: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  if (res.status === 429) limiterRefusals.count += 1
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => undefined) }
}

/** The header shape the ALB passes through, with the device's own viewer to the left of the edge. */
export const forwardedFor = (device: LoadDevice): string => `${device.viewerIp}, ${EDGE_IP}`

/** An assertion over `preimage`, consuming the device's next signCount. */
export function mintAssertion(device: LoadDevice, preimage: string): Promise<string> {
  device.signCount += 1
  return generateAssertion(
    createHash("sha256").update(preimage).digest(),
    device.signCount,
    TEST_APP_ID,
    false,
    device.credential,
  )
}

export interface StepTiming {
  step: string
  ms: number
  status: number
}

export interface OnboardResult {
  device: LoadDevice
  steps: StepTiming[]
  /** Assertion minting — driver CPU, timed outside the steps so it never reads as service time. */
  mintMs: number
  /** Each mint against the step it feeds, so the two non-pre-mintable ones can be read apart. */
  mints: { step: string; ms: number }[]
  register: HttpResult
  sign?: HttpResult
  sponsor?: HttpResult
  bundle?: HttpResult
  userOpHash?: Hex
}

/**
 * One whole onboarding: register the device key, sign the name, sponsor the op, submit it.
 *
 * Three of the four calls are assertion-gated and each binds a different preimage with a strictly
 * increasing signCount. Only the domain assertion is pre-mintable: the sponsor binds a fingerprint
 * over an op carrying the domain grant, and the bundle binds the userOpHash of the sponsored op.
 */
export async function onboard(base: string, device: LoadDevice): Promise<OnboardResult> {
  const steps: StepTiming[] = []
  const mints: { step: string; ms: number }[] = []
  const xff = { "x-forwarded-for": forwardedFor(device) }
  let mintMs = 0

  const mint = async (step: string, preimage: string): Promise<Record<string, string>> => {
    const started = performance.now()
    const assertion = await mintAssertion(device, preimage)
    const ms = performance.now() - started
    mints.push({ step, ms })
    mintMs += ms
    return { ...xff, [ASSERTION_HEADER]: assertion }
  }

  const step = async (name: string, run: () => Promise<HttpResult>): Promise<HttpResult> => {
    const started = performance.now()
    const res = await run()
    steps.push({ step: name, ms: performance.now() - started, status: res.status })
    return res
  }

  // The attestation is its own proof of possession, so this route carries no assertion.
  const register = await step("attest/key", () =>
    postJson(base, "/attest/key", { keyId: device.keyId, attestation: device.attestation }, xff),
  )
  if (register.status !== 201) return { device, steps, mintMs, mints, register }

  // Minting sits outside every `step` so a step's ms is the round trip alone.
  const signHeaders = await mint(
    "domain/sign",
    DOMAIN_SIGN_PREIMAGE(device.nameHash, device.account),
  )
  const sign = await step("domain/sign", () =>
    postJson(
      base,
      "/domain/sign",
      { keyId: device.keyId, nameHash: device.nameHash, userAddress: device.account },
      signHeaders,
    ),
  )
  if (sign.status !== 200) return { device, steps, mintMs, mints, register, sign }

  const op = onboardingOp(device, sign.body)
  const sponsorHeaders = await mint(
    "paymaster/sponsor",
    PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(op)),
  )
  const sponsor = await step("paymaster/sponsor", () =>
    postJson(
      base,
      "/paymaster/sponsor",
      { keyId: device.keyId, userOp: serializeUserOp(op) },
      sponsorHeaders,
    ),
  )
  if (sponsor.status !== 200) return { device, steps, mintMs, mints, register, sign, sponsor }

  const sponsoredOp = adoptSponsorship(op, sponsor.body)
  const userOpHash = fakeUserOpHash(sponsoredOp)
  const bundleHeaders = await mint("bundler/bundle", BUNDLER_BUNDLE_PREIMAGE(userOpHash))
  const bundle = await step("bundler/bundle", () =>
    postJson(
      base,
      "/bundler/bundle",
      { keyId: device.keyId, userOp: serializeUserOp(sponsoredOp) },
      bundleHeaders,
    ),
  )

  return { device, steps, mintMs, mints, register, sign, sponsor, bundle, userOpHash }
}

/** The onboarding op the allowlist sanctions: `[userSignup, addAuthKey]`, deploying via initCode. */
export function onboardingOp(
  device: LoadDevice,
  grant: { nonce: string; deadline: string; signature: Hex },
): PackedUserOperation {
  const r1Key = p256R1Key(hashToScalar(`load-r1:${device.keyId}`, P256_N))
  const callData = encodeExecuteBatch([
    {
      target: LOAD_REGISTRY,
      value: 0n,
      data: encodeUserSignup(
        {
          nameHash: device.nameHash,
          l2Address: `0x${"00".repeat(32)}` as Hex,
          rollupVersion: 1n,
          stealthPublicKey: { x: 0n, y: 0n },
          resolver: zeroAddress,
        },
        {
          nonce: BigInt(grant.nonce),
          deadline: BigInt(grant.deadline),
          signature: grant.signature,
        },
      ),
    },
    { target: device.account, value: 0n, data: encodeAddAuthKey(r1Key, "0x") },
  ])
  return buildUserOp({
    sender: device.account,
    nonce: 0n,
    callData,
    initCode: encodeAccountInitCode(LOAD_FACTORY, device.bootstrap),
    signature: DUMMY_K1_SIGNATURE,
  })
}

/** The sponsor-returned fields as the client adopts them onto its own op. */
function adoptSponsorship(op: PackedUserOperation, sponsored: any): PackedUserOperation {
  return {
    ...op,
    accountGasLimits: sponsored.accountGasLimits as Hex,
    preVerificationGas: BigInt(sponsored.preVerificationGas),
    gasFees: sponsored.gasFees as Hex,
    paymasterAndData: sponsored.paymasterAndData as Hex,
  }
}
