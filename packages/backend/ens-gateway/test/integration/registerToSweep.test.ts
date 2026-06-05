/**
 * Register → Sweep e2e (Unit 8).
 *
 * Proves the full owner path lands a row the existing SweepPoller can sweep, and
 * that the client (odd) and CCIP (even) nonce partitions are disjoint:
 *   1. Seed a user with stealth keys (derived from a fixed secret).
 *   2. Derive the client's odd-nonce address locally (same helper the client uses).
 *   3. POST /register-address → 2xx, row persisted.
 *   4. Assert getPendingAddresses() includes it with EVERY field triggerSweep reads.
 *   5. GET /deposit-address/:tag (CCIP) → mints an EVEN nonce; no collision.
 *
 * Requires a running Postgres (booted by the gateway vitest globalSetup).
 */

// Point createPool() at the test database before importing the app.
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test"

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import type { Server } from "node:http"
import { getAddress } from "viem"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  deriveStealthDepositAddress,
  StealthDepositBytecode,
} from "@obsidion/l1-bridge"

import { createApp } from "../../app.js"
import type { GatewayConfig } from "../../src/utils/config.js"
import { PgUserStore } from "../../src/stores/PgUserStore.js"
import { PgStealthAddressStore } from "../../src/stores/PgStealthAddressStore.js"
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "../unit/pgTestHelper.js"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const DUMMY_KEY = `0x${"00".repeat(31)}01` as `0x${string}`
const ROLLUP_ID = "0xR011up000000000000000000000000000000beef".toLowerCase()
const TAG = "alice"
const L2_ADDRESS = `0x${"11".repeat(32)}`
const SECRET = "0x00000000000000000000000000000000000000000000000000000000deadbeef"

const FACTORY = getAddress(`0x${"fa".repeat(20)}`)
const TOKEN = getAddress(`0x${"70".repeat(20)}`)
const PORTAL = getAddress(`0x${"b0".repeat(20)}`)
const CHAIN_ID = 11155111n

const stealthKeys = deriveStealthKeys(SECRET)
const refundKeys = deriveRefundBaseKeys(SECRET)
const viewingKeyNodeXpriv = extractViewingKeyNode(stealthKeys.viewingPrivateKey).privateExtendedKey

function config(): GatewayConfig {
  return {
    signerPrivateKey: DUMMY_KEY,
    l1RpcUrl: "http://localhost:8545", // valid URL for viem client construction; never called
    l1ChainId: CHAIN_ID,
    rollupId: ROLLUP_ID,
    factoryAddress: FACTORY,
    portalAddress: PORTAL,
    tokenAddress: TOKEN,
    relayerUrl: "",
    port: 0,
    responseTtl: 0,
    sweepPollInterval: 999_999_999,
    sweepStaleAfterMs: 999_999_999,
    sweepReconcileInterval: 999_999_999,
    resolverAddress: DUMMY_KEY,
    APP_ATTEST_ENABLED: false,
    IS_TEST_MODE: true, // skip signature; sandbox network passes the startup guard
    TAG_RESOLVER_ONLY: false,
    SWEEP_POLLER_ENABLED: false,
  } as GatewayConfig
}

let baseUrl: string
let server: Server
let shutdown: () => Promise<void>
let userStore: PgUserStore
let stealthStore: PgStealthAddressStore

beforeAll(async () => {
  await setupTestDb()
  userStore = new PgUserStore(getPool())
  stealthStore = new PgStealthAddressStore(getPool())

  const built = await createApp(config())
  shutdown = built.shutdown
  await new Promise<void>((resolve) => {
    server = built.app.listen(0, () => {
      baseUrl = `http://localhost:${(server.address() as { port: number }).port}`
      resolve()
    })
  })
})

afterAll(async () => {
  server?.close()
  await shutdown?.()
  await teardownTestDb()
})

beforeEach(async () => {
  await truncateAll()
  // Seed the user with stealth keys for every test.
  await userStore.register(TAG, `0x${"a1".repeat(32)}`, L2_ADDRESS, ROLLUP_ID, {
    xmtpAddress: `0x${"e2".repeat(20)}`,
    spendingPublicKey: stealthKeys.spendingPublicKey,
    viewingKeyNodeXpriv,
    refundBasePublicKey: refundKeys.refundBasePublicKey,
  })
})

// Derive the client's odd-nonce address exactly as the mobile allocator would.
function clientDerive(nonce: bigint) {
  return deriveStealthDepositAddress({
    spendingPublicKey: stealthKeys.spendingPublicKey,
    l2Address: L2_ADDRESS,
    viewingKeyNodeXpriv,
    refundBasePublicKey: refundKeys.refundBasePublicKey,
    nonce,
    chainId: CHAIN_ID,
    factory: FACTORY,
    token: TOKEN,
    portal: PORTAL,
    bytecode: StealthDepositBytecode,
  })
}

function registerAddress(body: Record<string, unknown>) {
  return fetch(`${baseUrl}/register-address`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("register → sweep e2e", () => {
  it("persists a client-registered row that is structurally sweepable", async () => {
    const derived = clientDerive(1n)

    const res = await registerAddress({
      tag: TAG,
      addressNonce: "1",
      depositAddress: derived.depositAddress,
      rollupId: ROLLUP_ID,
      timestamp: Math.floor(Date.now() / 1000),
      signature: `0x${"ab".repeat(65)}`, // ignored in IS_TEST_MODE
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe("pending")
    expect((body.depositAddress as string).toLowerCase()).toBe(derived.depositAddress.toLowerCase())

    // The row the SweepPoller will pick up must carry EVERY field triggerSweep reads.
    const pending = await stealthStore.getPendingAddresses()
    const row = pending.find(
      (r) => r.depositAddress.toLowerCase() === derived.depositAddress.toLowerCase(),
    )
    expect(row, "registered row must be pending and sweepable").toBeDefined()
    for (const field of [
      "salt",
      "recipientHash",
      "refundAddress",
      "recipient",
      "ephemeralPublicKey",
      "sharedSecret",
      "nonce",
    ] as const) {
      expect(row![field], `sweep field ${field} must be present`).toBeTruthy()
    }
    expect(row!.nonce).toBe("1")
    // The gateway re-derived these — they must equal the client's derivation.
    expect(row!.salt).toBe(derived.salt)
    expect(row!.recipientHash).toBe(derived.recipientHash)
    expect(row!.refundAddress.toLowerCase()).toBe(derived.refundAddress.toLowerCase())
  })

  it("rejects a client/gateway re-derivation mismatch", async () => {
    const res = await registerAddress({
      tag: TAG,
      addressNonce: "1",
      depositAddress: `0x${"99".repeat(20)}`, // not what the gateway derives
      rollupId: ROLLUP_ID,
      timestamp: Math.floor(Date.now() / 1000),
      signature: `0x${"ab".repeat(65)}`,
    })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("ADDRESS_MISMATCH")
  })

  it("mints EVEN nonces on the CCIP path, disjoint from the client's odd row", async () => {
    // Client registers odd nonce 1.
    const derived = clientDerive(1n)
    await registerAddress({
      tag: TAG,
      addressNonce: "1",
      depositAddress: derived.depositAddress,
      rollupId: ROLLUP_ID,
      timestamp: Math.floor(Date.now() / 1000),
      signature: `0x${"ab".repeat(65)}`,
    })

    // CCIP generate() allocates the next even nonce above the max (1) → 2.
    const ccip = await fetch(`${baseUrl}/deposit-address/${TAG}`)
    expect(ccip.status).toBe(200)
    const ccipAddr = (await ccip.json()).depositAddress as string

    const rows = await stealthStore.getPendingAddresses()
    const ccipRow = rows.find((r) => r.depositAddress.toLowerCase() === ccipAddr.toLowerCase())
    expect(ccipRow, "CCIP row present").toBeDefined()
    expect(BigInt(ccipRow!.nonce) % 2n).toBe(0n) // even
    expect(ccipRow!.nonce).toBe("2")

    // Disjoint: the client's odd row and the CCIP even row are different addresses.
    expect(ccipAddr.toLowerCase()).not.toBe(derived.depositAddress.toLowerCase())
    expect(rows.map((r) => r.nonce).sort()).toEqual(["1", "2"])
  })
})
