/**
 * DeployListener integration test — against a real Anvil chain.
 *
 * Verifies the chain-as-done-bus observer end-to-end: a real
 * StealthDepositFactory.deploy() emits `StealthDepositDeployed`, and the
 * listener marks the matching stealth row swept — the universal "this deposit
 * is bridged" signal that lets /pending-sweeps stay unswept-only without the
 * gateway phoning any relayer.
 *
 *   1. Cold start: empty deploy cursor → initialised to current L1 head, no
 *      retrospective marking.
 *   2. Happy path: deploy() for a tracked pending address marks it swept and
 *      advances the deploy cursor past the event block.
 *   3. Untracked deposit address: a deploy for an address with no DB row is
 *      ignored (no row created, no error) but the cursor still advances.
 *   4. Backfill on restart: a deploy that happens while the listener is stopped
 *      is replayed exactly once on restart and marks swept idempotently.
 *
 * Prerequisites:
 *   - Anvil running on http://127.0.0.1:8545
 *   - Docker available for the test Postgres container (vitest globalSetup)
 *
 * Runs in HTTP-poll fallback mode (l1WsUrl unset) — same backfill / handler /
 * cursor code paths as WS, only the transport differs. The listener uses a
 * SEPARATE cursor key (`<chainId>:deploy`) from TransferListener.
 */

// Point createPool() at the test database
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test"

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import {
  createPublicClient,
  createWalletClient,
  http,
  toHex,
  type PublicClient,
  type WalletClient,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import { privateKeyToAccount, type Address } from "viem/accounts"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { DeployListener } from "../src/services/DeployListener.js"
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

// ── Forge artifacts ────────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "l1-bridge")

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

const Factory = loadArtifact("out/StealthDepositFactory.sol/StealthDepositFactory.json")
const MockERC20 = loadArtifact("out/StealthDeposit.t.sol/MockERC20.json")
const MockPortal = loadArtifact("out/StealthDeposit.t.sol/MockPortal.json")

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
    SWEEP_POLLER_ENABLED: false,
    ...overrides,
  }
}

const REFUND_ADDR = "0x000000000000000000000000000000000000bEEF" as Address

function makeRecord(depositAddress: Address): StealthAddressRecord {
  const fillerHex32 = `0x${"11".repeat(32)}` as Hex
  return {
    depositAddress,
    salt: fillerHex32,
    recipientHash: fillerHex32,
    refundAddress: REFUND_ADDR,
    ephemeralPublicKey: `0x${"04".repeat(33)}` as Hex,
    sharedSecret: fillerHex32,
    nonce: "0",
    recipient: REFUND_ADDR,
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
let factoryAddress: Address
let tokenAddress: Address
let portalAddress: Address
let stealthStore: PgStealthAddressStore
let cursorStore: PgEventCursorStore
let infraAvailable = false

// DeployListener keys its cursor separately from TransferListener.
const DEPLOY_CURSOR_KEY = `${L1_CHAIN_ID.LOCAL}:deploy`

// Unique recipientHash per deploy so each CREATE2 address is distinct — the
// shared anvil instance persists deployed contracts across tests, and a repeat
// deploy to the same address reverts.
let recipientHashCounter = 0x5000
function nextRecipientHash(): Hex {
  recipientHashCounter += 1
  return toHex(recipientHashCounter, { size: 32 })
}

async function nextNonce(): Promise<number> {
  return publicClient.getTransactionCount({ address: ANVIL_ACCOUNT.address, blockTag: "pending" })
}

async function deployContract(artifact: {
  abi: any[]
  bytecode: `0x${string}`
}, args: any[] = []): Promise<Address> {
  const hash = await walletClient.deployContract({
    account: ANVIL_ACCOUNT,
    chain: foundry,
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args,
    nonce: await nextNonce(),
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  return receipt.contractAddress!
}

beforeAll(async () => {
  if (!(await isAnvilRunning())) {
    console.warn(
      "\n⚠️  Anvil not running on http://127.0.0.1:8545. Skipping DeployListener anvil tests.\n",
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

  factoryAddress = await deployContract(Factory)
  tokenAddress = await deployContract(MockERC20)
  portalAddress = await deployContract(MockPortal, [tokenAddress])

  stealthStore = new PgStealthAddressStore(getPool())
  cursorStore = new PgEventCursorStore(getPool())

  infraAvailable = true
}, 60_000)

afterAll(async () => {
  if (!infraAvailable) return
  await teardownTestDb()
})

beforeEach(async () => {
  if (!infraAvailable) return
  await truncateAll()
})

/**
 * Compute the CREATE2 deposit address for a fresh recipientHash, fund it, and
 * call factory.deploy() — which emits `StealthDepositDeployed(depositAddress…)`.
 * Returns the deposit address and the block the deploy landed in.
 */
async function deployStealthDeposit(): Promise<{ depositAddress: Address; blockNumber: bigint }> {
  const recipientHash = nextRecipientHash()

  const salt = (await publicClient.readContract({
    address: factoryAddress,
    abi: Factory.abi,
    functionName: "computeSalt",
    args: [recipientHash, REFUND_ADDR, tokenAddress],
  })) as Hex

  const depositAddress = (await publicClient.readContract({
    address: factoryAddress,
    abi: Factory.abi,
    functionName: "computeAddress",
    args: [salt, recipientHash, REFUND_ADDR, tokenAddress, portalAddress],
  })) as Address

  // Fund the predicted address so the constructor's sweep-to-portal has balance.
  const mintHash = await walletClient.writeContract({
    address: tokenAddress,
    abi: MockERC20.abi,
    functionName: "mint",
    args: [depositAddress, 100n * 10n ** 6n],
    chain: foundry,
    account: ANVIL_ACCOUNT,
    nonce: await nextNonce(),
  })
  await publicClient.waitForTransactionReceipt({ hash: mintHash })

  const deployHash = await walletClient.writeContract({
    address: factoryAddress,
    abi: Factory.abi,
    functionName: "deploy",
    args: [salt, recipientHash, REFUND_ADDR, tokenAddress, portalAddress],
    chain: foundry,
    account: ANVIL_ACCOUNT,
    nonce: await nextNonce(),
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash })
  return { depositAddress, blockNumber: receipt.blockNumber }
}

function buildListener(): DeployListener {
  // No WS URL → HTTP-poll fallback. Same cursor / handler code paths as WS.
  const config = buildConfig({ factoryAddress, tokenAddress, portalAddress })
  return new DeployListener(config, stealthStore, cursorStore)
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("DeployListener (anvil)", () => {
  it("initialises the deploy cursor to the current L1 head on cold start", async () => {
    if (!infraAvailable) return

    const head = await publicClient.getBlockNumber()
    const listener = buildListener()
    try {
      await listener.start()
      const cursor = await cursorStore.get(DEPLOY_CURSOR_KEY)
      expect(cursor).not.toBeNull()
      expect(cursor!).toBeGreaterThanOrEqual(head)
    } finally {
      listener.stop()
    }
  })

  it("marks a tracked pending address swept when StealthDepositDeployed fires", async () => {
    if (!infraAvailable) return

    const listener = buildListener()
    try {
      await listener.start()

      const { depositAddress, blockNumber } = await deployStealthDeposit()
      await stealthStore.addAddress(makeRecord(depositAddress))

      await waitFor(
        async () => {
          const r = await stealthStore.getAddress(depositAddress)
          return r?.status === "swept"
        },
        { label: "row marked swept", timeoutMs: 20_000 },
      )

      // Cursor advances past the deploy block.
      await waitFor(
        async () => {
          const c = await cursorStore.get(DEPLOY_CURSOR_KEY)
          return c !== null && c >= blockNumber
        },
        { label: `deploy cursor >= ${blockNumber}`, timeoutMs: 20_000 },
      )
    } finally {
      listener.stop()
    }
  })

  it("ignores deploys for addresses outside the tracked set (cursor still advances)", async () => {
    if (!infraAvailable) return

    const listener = buildListener()
    try {
      await listener.start()

      // No DB record for this deposit address.
      const { depositAddress, blockNumber } = await deployStealthDeposit()

      await waitFor(
        async () => {
          const c = await cursorStore.get(DEPLOY_CURSOR_KEY)
          return c !== null && c >= blockNumber
        },
        { label: `deploy cursor >= ${blockNumber}`, timeoutMs: 20_000 },
      )

      // markSwept on an unknown address is a no-op — no row was conjured.
      expect(await stealthStore.getAddress(depositAddress)).toBeNull()
    } finally {
      listener.stop()
    }
  })

  it("backfills a deploy that happened while the listener was stopped (once)", async () => {
    if (!infraAvailable) return

    // Phase 1: cold-start to initialise the cursor, then stop.
    const first = buildListener()
    await first.start()
    first.stop()

    // Phase 2: while no listener runs, register a pending row and deploy it.
    const { depositAddress } = await deployStealthDeposit()
    await stealthStore.addAddress(makeRecord(depositAddress))
    expect((await stealthStore.getAddress(depositAddress))!.status).toBe("pending")

    // Phase 3: a fresh listener replays the missed deploy via eth_getLogs and
    // marks swept. The status_updated_at after the first transition is fixed,
    // so a replay (markSwept → false) leaves it swept without thrashing.
    const second = buildListener()
    try {
      await second.start()

      await waitFor(
        async () => {
          const r = await stealthStore.getAddress(depositAddress)
          return r?.status === "swept"
        },
        { label: "swept via backfill", timeoutMs: 20_000 },
      )

      // Replays are idempotent: markSwept reports no transition once swept.
      expect(await stealthStore.markSwept(depositAddress)).toBe(false)
    } finally {
      second.stop()
    }
  })
})
