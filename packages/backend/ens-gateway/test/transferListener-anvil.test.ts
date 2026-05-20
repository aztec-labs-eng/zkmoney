/**
 * TransferListener integration test — against a real Anvil chain.
 *
 * Verifies the WS-driven funding-detection pipeline end-to-end:
 *
 *   1. Cold start: empty cursor → initialised to current L1 head, no
 *      retrospective scan.
 *   2. Happy path: minting USDC to a tracked pending address triggers
 *      `POST /sweep` on the mock relayer and advances the cursor past the
 *      Transfer event.
 *   3. Untracked recipient: Transfer to an address NOT in the pending set
 *      is ignored (no relayer dispatch) but the cursor still advances.
 *   4. Backfill on restart: events that happen while the listener is
 *      stopped are replayed exactly once when it restarts (cursor closes
 *      the gap via eth_getLogs).
 *   5. Resweep path: when the deposit address already has code, the
 *      listener routes to `POST /resweep` instead of `/sweep`.
 *
 * Prerequisites:
 *   - Anvil running on http://127.0.0.1:8545
 *   - Docker available for the test Postgres container (vitest globalSetup)
 *
 * The listener runs in HTTP-poll fallback mode (l1WsUrl unset). watchEvent's
 * poll fallback hits the same code paths as WS (same backfill, same handler,
 * same cursor advance) — only the underlying transport differs.
 */

// Point createPool() at the test database
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test"

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import express from "express"
import type { Express } from "express"
import { createServer, type Server } from "http"
import {
  createPublicClient,
  createWalletClient,
  http,
  type PublicClient,
  type WalletClient,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import { privateKeyToAccount, type Address } from "viem/accounts"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { TransferListener } from "../src/services/TransferListener.js"
import { PgEventCursorStore } from "../src/stores/PgEventCursorStore.js"
import { PgStealthAddressStore } from "../src/stores/PgStealthAddressStore.js"
import type { GatewayConfig } from "../src/utils/config.js"
import type { StealthAddressRecord } from "../src/stores/IStealthAddressStore.js"
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./unit/pgTestHelper.js"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"

// ── Anvil ────────────────────────────────────────────────────────────────────

const ANVIL_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex
const ANVIL_ACCOUNT = privateKeyToAccount(ANVIL_PRIVATE_KEY)
const ANVIL_RPC = L1_RPC_URL.LOCAL

async function isAnvilRunning(): Promise<boolean> {
  try {
    const client = createPublicClient({ chain: foundry, transport: http(ANVIL_RPC) })
    await client.getChainId()
    return true
  } catch {
    return false
  }
}

// ── Forge artifact ───────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "l1-bridge")

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

const MockERC20 = loadArtifact("out/StealthDeposit.t.sol/MockERC20.json")

// ── Mock relayer ─────────────────────────────────────────────────────────────

interface RelayerCall {
  endpoint: "/sweep" | "/resweep"
  body: any
}

interface MockRelayer {
  url: string
  calls: RelayerCall[]
  reset(): void
  stop(): Promise<void>
}

async function startMockRelayer(): Promise<MockRelayer> {
  const calls: RelayerCall[] = []
  const app: Express = express()
  app.use(express.json())

  app.post("/sweep", (req, res) => {
    calls.push({ endpoint: "/sweep", body: req.body })
    res.json({ jobId: `sweep-job-${calls.length}` })
  })

  app.post("/resweep", (req, res) => {
    calls.push({ endpoint: "/resweep", body: req.body })
    res.json({ jobId: `resweep-job-${calls.length}` })
  })

  // /sweep/:jobId is consulted by SweepReconciler, not TransferListener; stub
  // it anyway so an accidental cross-talk shows up as a clear 200.
  app.get("/sweep/:jobId", (_req, res) => {
    res.json({ status: "running" })
  })

  const server: Server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const addr = server.address()
  if (!addr || typeof addr !== "object") throw new Error("mock relayer failed to bind")
  const url = `http://127.0.0.1:${addr.port}`

  return {
    url,
    calls,
    reset() {
      calls.length = 0
    },
    async stop() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      )
    },
  }
}

// ── Fixture helpers ──────────────────────────────────────────────────────────

function buildConfig(overrides: Partial<GatewayConfig>): GatewayConfig {
  return {
    signerPrivateKey: ANVIL_PRIVATE_KEY,
    l1RpcUrl: ANVIL_RPC,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    rollupId: String(L1_CHAIN_ID.LOCAL),
    factoryAddress: "0x0000000000000000000000000000000000000000",
    portalAddress: "0x0000000000000000000000000000000000000000",
    tokenAddress: "0x0000000000000000000000000000000000000000",
    relayerUrl: "http://127.0.0.1:0",
    port: 0,
    responseTtl: 0,
    sweepStaleAfterMs: 999_999_999,
    sweepReconcileInterval: 999_999_999,
    resolverAddress: "0x0000000000000000000000000000000000000000",
    APP_ATTEST_ENABLED: false,
    IS_TEST_MODE: true,
    TAG_RESOLVER_ONLY: false,
    ...overrides,
  }
}

function makeRecord(depositAddress: Address): StealthAddressRecord {
  const fillerHex32 = `0x${"11".repeat(32)}` as Hex
  const fillerAddr = "0x2222222222222222222222222222222222222222" as Address
  return {
    depositAddress,
    salt: fillerHex32,
    recipientHash: fillerHex32,
    recoveryAddress: fillerAddr,
    ephemeralPublicKey: `0x${"04".repeat(33)}` as Hex,
    blindingSalt: fillerHex32,
    nonce: "0",
    recipient: fillerAddr,
    username: `user-${depositAddress.slice(2, 8)}`,
    status: "pending",
    createdAt: Date.now(),
  }
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  { timeoutMs = 15_000, intervalMs = 100, label = "predicate" } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`)
}

// ── Test state ───────────────────────────────────────────────────────────────

let publicClient: PublicClient
let walletClient: WalletClient
let tokenAddress: Address
let relayer: MockRelayer
let stealthStore: PgStealthAddressStore
let cursorStore: PgEventCursorStore
let infraAvailable = false

const CHAIN_KEY = String(L1_CHAIN_ID.LOCAL)

// Pre-generated random-looking deposit addresses (anvil has no record of them
// so a Transfer to one only matters because we've inserted a DB record).
const ADDR_PENDING = "0x1111111111111111111111111111111111111111" as Address
const ADDR_UNTRACKED = "0x2222222222222222222222222222222222222222" as Address
const ADDR_FOR_BACKFILL = "0x3333333333333333333333333333333333333333" as Address
const ADDR_RESWEEP = "0x4444444444444444444444444444444444444444" as Address

beforeAll(async () => {
  if (!(await isAnvilRunning())) {
    console.warn(
      "\n⚠️  Anvil not running on http://127.0.0.1:8545. Skipping TransferListener anvil tests.\n",
    )
    return
  }

  await setupTestDb()

  publicClient = createPublicClient({ chain: foundry, transport: http(ANVIL_RPC) }) as PublicClient
  walletClient = createWalletClient({
    account: ANVIL_ACCOUNT,
    chain: foundry,
    transport: http(ANVIL_RPC),
  })

  // Deploy MockERC20
  const hash = await walletClient.deployContract({
    account: ANVIL_ACCOUNT,
    chain: foundry,
    abi: MockERC20.abi,
    bytecode: MockERC20.bytecode,
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  tokenAddress = receipt.contractAddress!

  relayer = await startMockRelayer()
  stealthStore = new PgStealthAddressStore(getPool())
  cursorStore = new PgEventCursorStore(getPool())

  infraAvailable = true
}, 30_000)

afterAll(async () => {
  if (!infraAvailable) return
  await relayer.stop()
  await teardownTestDb()
})

beforeEach(async () => {
  if (!infraAvailable) return
  await truncateAll()
  relayer.reset()
})

/**
 * Send USDC to `to` via a real Transfer event. The test MockERC20's `mint()`
 * doesn't emit Transfer, so we mint to the funder first, then `transfer()`
 * onward — that's the call that emits `Transfer(funder, to, amount)`.
 *
 * Explicitly fetches the next nonce from the chain to avoid viem's
 * auto-nonce cache races when multiple tests run back-to-back on the same
 * anvil instance.
 *
 * Returns the block number of the Transfer.
 */
async function sendToken(to: Address, amount: bigint): Promise<bigint> {
  const mintNonce = await publicClient.getTransactionCount({
    address: ANVIL_ACCOUNT.address,
    blockTag: "pending",
  })
  const mintHash = await walletClient.writeContract({
    address: tokenAddress,
    abi: MockERC20.abi,
    functionName: "mint",
    args: [ANVIL_ACCOUNT.address, amount],
    chain: foundry,
    account: ANVIL_ACCOUNT,
    nonce: mintNonce,
  })
  await publicClient.waitForTransactionReceipt({ hash: mintHash })

  const transferNonce = await publicClient.getTransactionCount({
    address: ANVIL_ACCOUNT.address,
    blockTag: "pending",
  })
  const transferHash = await walletClient.writeContract({
    address: tokenAddress,
    abi: MockERC20.abi,
    functionName: "transfer",
    args: [to, amount],
    chain: foundry,
    account: ANVIL_ACCOUNT,
    nonce: transferNonce,
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transferHash })
  return receipt.blockNumber
}

function buildListener(opts: { pollIntervalMs?: number } = {}): TransferListener {
  // No WS URL → HTTP-poll fallback (the actual fallback path TransferListener
  // exposes). Same cursor / handler / dispatch code paths as WS; only the
  // transport differs.
  const config = buildConfig({
    tokenAddress,
    relayerUrl: relayer.url,
  })
  return new TransferListener(config, stealthStore, cursorStore)
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("TransferListener (anvil)", () => {
  it("initialises the cursor to the current L1 head on cold start", async () => {
    if (!infraAvailable) return

    const head = await publicClient.getBlockNumber()
    const listener = buildListener()
    try {
      await listener.start()
      const cursor = await cursorStore.get(CHAIN_KEY)
      expect(cursor).not.toBeNull()
      // Cursor lands at-or-after head; if a block was mined between the read
      // and start(), it could be one higher.
      expect(cursor!).toBeGreaterThanOrEqual(head)
      expect(relayer.calls.length).toBe(0) // no retroactive scan
    } finally {
      listener.stop()
    }
  })

  it("dispatches POST /sweep when a tracked pending address is funded", async () => {
    if (!infraAvailable) return

    await stealthStore.addAddress(makeRecord(ADDR_PENDING))
    const listener = buildListener()
    try {
      await listener.start()
      const cursorBefore = await cursorStore.get(CHAIN_KEY)

      const blockNumber = await sendToken(ADDR_PENDING, 100n * 10n ** 6n)

      await waitFor(() => relayer.calls.some((c) => c.endpoint === "/sweep"), {
        label: "/sweep dispatch",
        timeoutMs: 20_000,
      })

      const sweepCall = relayer.calls.find((c) => c.endpoint === "/sweep")!
      expect(sweepCall.body.depositAddress).toBe(ADDR_PENDING)

      // Cursor advances past the funding block. (HTTP polling may take a
      // couple ticks to catch up — give it room.)
      await waitFor(
        async () => {
          const c = await cursorStore.get(CHAIN_KEY)
          return c !== null && c >= blockNumber
        },
        { label: `cursor >= ${blockNumber}`, timeoutMs: 20_000 },
      )

      // Funding details captured + status moved to sweeping with the jobId
      // the relayer mock returned.
      const record = await stealthStore.getAddress(ADDR_PENDING)
      expect(record).not.toBeNull()
      expect(record!.status).toBe("sweeping")
      expect(record!.sweepJobId).toBeTruthy()
      expect(record!.fundingTxHash).toBeTruthy()
      expect(record!.fundingAmount).toBe((100n * 10n ** 6n).toString())

      expect(cursorBefore).not.toBeNull()
    } finally {
      listener.stop()
    }
  })

  it("ignores Transfers to addresses outside the pending set (cursor still advances)", async () => {
    if (!infraAvailable) return

    // No DB record for ADDR_UNTRACKED.
    const listener = buildListener()
    try {
      await listener.start()

      const blockNumber = await sendToken(ADDR_UNTRACKED, 42n)

      await waitFor(
        async () => {
          const c = await cursorStore.get(CHAIN_KEY)
          return c !== null && c >= blockNumber
        },
        { label: `cursor >= ${blockNumber}`, timeoutMs: 20_000 },
      )

      expect(relayer.calls.length).toBe(0)
    } finally {
      listener.stop()
    }
  })

  it("backfills events missed while the listener was stopped", async () => {
    if (!infraAvailable) return

    // Phase 1: bring the listener up so the cursor is initialised, then
    // shut it down before the funding tx fires.
    const first = buildListener()
    await first.start()
    const cursorAtStop = await cursorStore.get(CHAIN_KEY)
    first.stop()
    expect(cursorAtStop).not.toBeNull()

    // Phase 2: while no listener is running, register a pending address
    // and mint USDC to it. No relayer call should happen in this window.
    await stealthStore.addAddress(makeRecord(ADDR_FOR_BACKFILL))
    const blockNumber = await sendToken(ADDR_FOR_BACKFILL, 50n * 10n ** 6n)
    expect(relayer.calls.length).toBe(0)

    // Phase 3: start a fresh listener. The eth_getLogs backfill on start()
    // must replay the missed Transfer event and dispatch /sweep exactly once.
    const second = buildListener()
    try {
      await second.start()

      await waitFor(() => relayer.calls.some((c) => c.endpoint === "/sweep"), {
        label: "/sweep replayed via backfill",
        timeoutMs: 20_000,
      })

      const sweepCalls = relayer.calls.filter(
        (c) => c.endpoint === "/sweep" && c.body.depositAddress === ADDR_FOR_BACKFILL,
      )
      expect(sweepCalls.length).toBe(1) // exactly once, not duplicated

      await waitFor(
        async () => {
          const c = await cursorStore.get(CHAIN_KEY)
          return c !== null && c >= blockNumber
        },
        { label: `cursor >= ${blockNumber} after backfill`, timeoutMs: 20_000 },
      )
    } finally {
      second.stop()
    }
  })

  it("dispatches POST /resweep when the deposit address already has code", async () => {
    if (!infraAvailable) return

    // Deploy a throwaway contract and use its address as the "already
    // deployed" stealth deposit — anvil's getCode at that address returns
    // non-empty, which is the signal TransferListener uses to route to
    // /resweep instead of /sweep.
    const deployedHash = await walletClient.deployContract({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      abi: MockERC20.abi,
      bytecode: MockERC20.bytecode,
    })
    const deployedReceipt = await publicClient.waitForTransactionReceipt({ hash: deployedHash })
    const deployedAddress = deployedReceipt.contractAddress!

    await stealthStore.addAddress(makeRecord(deployedAddress))

    const listener = buildListener()
    try {
      await listener.start()
      await sendToken(deployedAddress, 10n * 10n ** 6n)

      await waitFor(() => relayer.calls.some((c) => c.endpoint === "/resweep"), {
        label: "/resweep dispatch",
        timeoutMs: 20_000,
      })

      // /sweep must NOT have been called for this address.
      const wrongRoute = relayer.calls.find(
        (c) => c.endpoint === "/sweep" && c.body.depositAddress === deployedAddress,
      )
      expect(wrongRoute).toBeUndefined()

      const record = await stealthStore.getAddress(deployedAddress)
      // Resweep path now lives in its own status so the reconciler can
      // distinguish initial sweeps from re-sweeps on recovery.
      expect(record!.status).toBe("resweep_pending")
      expect(record!.sweepJobId).toBeTruthy()
    } finally {
      listener.stop()
    }
  })

  // ── Repeat-transfer flow (Unit 8) ────────────────────────────────────────

  it("dispatches POST /resweep when a Transfer hits an already-swept address", async () => {
    if (!infraAvailable) return

    // Seed a record already marked `swept` — this is the "user sent more
    // USDC after the first deposit settled" scenario. The contract is
    // already deployed (so /resweep is the right route), but we only need
    // bytecode at the address; use a throwaway MockERC20 deploy as a stand-in.
    const deployedHash = await walletClient.deployContract({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      abi: MockERC20.abi,
      bytecode: MockERC20.bytecode,
    })
    const deployedReceipt = await publicClient.waitForTransactionReceipt({ hash: deployedHash })
    const deployedAddress = deployedReceipt.contractAddress!

    await stealthStore.addAddress(makeRecord(deployedAddress))
    await stealthStore.updateStatus(deployedAddress, "swept")

    const listener = buildListener()
    try {
      await listener.start()
      await sendToken(deployedAddress, 13n * 10n ** 6n)

      await waitFor(() => relayer.calls.some((c) => c.endpoint === "/resweep"), {
        label: "/resweep on already-swept address",
        timeoutMs: 20_000,
      })

      const resweepCall = relayer.calls.find(
        (c) => c.endpoint === "/resweep" && c.body.depositAddress === deployedAddress,
      )
      expect(resweepCall).toBeTruthy()

      // /sweep must NOT have been called for this address.
      const sweepCall = relayer.calls.find(
        (c) => c.endpoint === "/sweep" && c.body.depositAddress === deployedAddress,
      )
      expect(sweepCall).toBeUndefined()

      const refreshed = await stealthStore.getAddress(deployedAddress)
      expect(refreshed!.status).toBe("resweep_pending")
      expect(refreshed!.sweepJobId).toBeTruthy()
    } finally {
      listener.stop()
    }
  })

  it("queues a follow-up resweep (no new dispatch) when a Transfer arrives during an active job", async () => {
    if (!infraAvailable) return

    // First transfer kicks off /sweep on a fresh pending address.
    await stealthStore.addAddress(makeRecord(ADDR_RESWEEP))
    const listener = buildListener()
    try {
      await listener.start()
      await sendToken(ADDR_RESWEEP, 50n * 10n ** 6n)

      await waitFor(() => relayer.calls.some((c) => c.endpoint === "/sweep"), {
        label: "initial /sweep dispatch",
        timeoutMs: 20_000,
      })

      const firstSweep = relayer.calls.find(
        (c) => c.endpoint === "/sweep" && c.body.depositAddress === ADDR_RESWEEP,
      )!

      // Wait for the listener to persist the job id so the second Transfer
      // hits the "sweeping with sweepJobId" branch, not the rare
      // "sweeping with no jobId" race.
      await waitFor(
        async () => {
          const r = await stealthStore.getAddress(ADDR_RESWEEP)
          return r?.status === "sweeping" && !!r.sweepJobId
        },
        { label: "record marked sweeping with jobId", timeoutMs: 5_000 },
      )

      const recordBefore = await stealthStore.getAddress(ADDR_RESWEEP)
      const sweepJobBefore = recordBefore!.sweepJobId

      // Second transfer arrives while the first job is still in flight.
      // The listener must NOT post /sweep again or /resweep; it must just
      // flip resweep_requested = true so the reconciler can dispatch one
      // follow-up after the current job finishes.
      const dispatchCountBefore = relayer.calls.length
      const secondBlock = await sendToken(ADDR_RESWEEP, 25n * 10n ** 6n)

      await waitFor(
        async () => {
          const r = await stealthStore.getAddress(ADDR_RESWEEP)
          return r?.resweepRequested === true
        },
        { label: "resweep_requested set on follow-up Transfer", timeoutMs: 20_000 },
      )

      // No additional dispatch should have happened for the second transfer.
      expect(relayer.calls.length).toBe(dispatchCountBefore)

      const recordAfter = await stealthStore.getAddress(ADDR_RESWEEP)
      // Status / jobId unchanged — still pointing at the first job.
      expect(recordAfter!.status).toBe("sweeping")
      expect(recordAfter!.sweepJobId).toBe(sweepJobBefore)
      expect(recordAfter!.resweepRequested).toBe(true)

      // Cursor advances past the second block too — at-least-once
      // semantics, not "wedged on a duplicate event".
      await waitFor(
        async () => {
          const c = await cursorStore.get(CHAIN_KEY)
          return c !== null && c >= secondBlock
        },
        { label: `cursor >= ${secondBlock} after queued follow-up`, timeoutMs: 5_000 },
      )

      // Sanity-check the initial /sweep body so a refactor that swaps args
      // doesn't silently break payload shape.
      expect(firstSweep.body.depositAddress).toBe(ADDR_RESWEEP)
    } finally {
      listener.stop()
    }
  })
})
