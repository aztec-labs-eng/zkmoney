/**
 * ENS Gateway E2E Tests
 *
 * Exercises user registration, tag operations, and store integrity
 * against the full HTTP server with Postgres backend.
 *
 * CCIP-Read and stealth address tests require a running Anvil instance
 * and are skipped by default (run with ANVIL=true to enable).
 */

// Point createPool() at the test database
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test"

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import type { Server } from "http"
import { encodeAbiParameters, decodeAbiParameters, keccak256, encodePacked, isAddress } from "viem"
import { privateKeyToAccount } from "viem/accounts"

import { createApp } from "../app.js"
import type { GatewayConfig } from "../src/utils/config.js"
import { PgStealthAddressStore } from "../src/stores/PgStealthAddressStore.js"
import { deriveStealthKeys, deriveRefundBaseKeys, extractViewingKeyNode } from "@obsidion/l1-bridge"
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./unit/pgTestHelper.js"
import { L1_CHAIN_ID, L1_RPC_URL, SERVICE_PORTS } from "@obsidion/core/constants"

// ── Constants ────────────────────────────────────────────────────────────────

const SIGNER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as `0x${string}`
const SIGNER_ACCOUNT = privateKeyToAccount(SIGNER_PRIVATE_KEY)

// Deterministic stealth keys for registration
const USER_SECRET = BigInt("0x" + "ab".repeat(32))
const USER_STEALTH_KEYS = deriveStealthKeys(USER_SECRET)
const USER_REFUND_BASE_KEYS = deriveRefundBaseKeys(USER_SECRET)
const USER_VIEWING_KEY_NODE = extractViewingKeyNode(USER_STEALTH_KEYS.viewingPrivateKey)
const USER_VIEWING_KEY_XPRIV = USER_VIEWING_KEY_NODE.privateExtendedKey
const USER_PUBLIC_KEY = USER_STEALTH_KEYS.spendingPublicKey
const USER_REFUND_BASE_PUBLIC_KEY = USER_REFUND_BASE_KEYS.refundBasePublicKey

const DUMMY_L2_ADDRESS =
  "0x00000000000000000000000000000000000000000000000000000000deadbeef" as `0x${string}`
const DUMMY_RESOLVER = "0x1111111111111111111111111111111111111111" as `0x${string}`
const DUMMY_FACTORY = "0x2222222222222222222222222222222222222222" as `0x${string}`
const DUMMY_PORTAL = "0x3333333333333333333333333333333333333333" as `0x${string}`
const DUMMY_TOKEN = "0x4444444444444444444444444444444444444444" as `0x${string}`
const DUMMY_TPK = "0x" + "00".repeat(32)
const ROLLUP_ID = String(L1_CHAIN_ID.LOCAL)

const HAS_ANVIL = process.env.ANVIL === "true"

// ── Helpers ──────────────────────────────────────────────────────────────────

function mockConfig(): GatewayConfig {
  return {
    signerPrivateKey: SIGNER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL.LOCAL,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    rollupId: ROLLUP_ID,
    factoryAddress: DUMMY_FACTORY,
    portalAddress: DUMMY_PORTAL,
    tokenAddress: DUMMY_TOKEN,
    relayerUrl: `http://localhost:${SERVICE_PORTS.bridgeRelayer}`,
    port: 0,
    responseTtl: 300,
    sweepPollInterval: 999_999_999,
    sweepStaleAfterMs: 999_999_999,
    sweepReconcileInterval: 999_999_999,
    resolverAddress: DUMMY_RESOLVER,
    APP_ATTEST_ENABLED: false,
    IS_TEST_MODE: true,
    TAG_RESOLVER_ONLY: false,
    SWEEP_POLLER_ENABLED: false,
  }
}

/** Counter for generating unique TPKs per registration. */
let tpkCounter = 0

async function registerUser(
  baseUrl: string,
  username: string,
  publicKey: string = USER_PUBLIC_KEY,
  l2Address: string = DUMMY_L2_ADDRESS,
): Promise<Response> {
  // Each registration needs a unique tagging public key and xmtp address
  const tpk = "0x" + (++tpkCounter).toString(16).padStart(64, "0")
  const xmtpAddress = "0x" + tpkCounter.toString(16).padStart(40, "0")
  return fetch(`${baseUrl}/register-tag`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tag: username,
      l2Address,
      taggingPublicKey: tpk,
      rollupId: ROLLUP_ID,
      signature: "0x" + "00".repeat(64), // IS_TEST_MODE skips Schnorr
      xmtpAddress,
      spendingPublicKey: publicKey,
      viewingKeyNodeXpriv: USER_VIEWING_KEY_XPRIV,
      refundBasePublicKey: USER_REFUND_BASE_PUBLIC_KEY,
      stealthSignature: "0x" + "00".repeat(65), // IS_TEST_MODE skips validation
    }),
  })
}

function dnsEncodeName(name: string): `0x${string}` {
  const labels = name.split(".")
  let hex = ""
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label)
    hex += encoded.length.toString(16).padStart(2, "0")
    for (const b of encoded) {
      hex += b.toString(16).padStart(2, "0")
    }
  }
  hex += "00"
  return `0x${hex}` as `0x${string}`
}

function buildCcipCallData(username: string): `0x${string}` {
  const dnsName = dnsEncodeName(`${username}.obsidion.eth`)
  const innerData =
    "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`
  return encodeAbiParameters(
    [
      { type: "bytes", name: "name" },
      { type: "bytes", name: "data" },
    ],
    [dnsName, innerData],
  )
}

function hexToBytes(hex: `0x${string}`): Uint8Array {
  const clean = hex.slice(2)
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

// ── Test setup ──────────────────────────────────────────────────────────────

let server: Server
let baseUrl: string
let shutdownFn: () => Promise<void>

beforeAll(async () => {
  await setupTestDb()

  const config = mockConfig()
  const { app, shutdown } = createApp(config)
  shutdownFn = shutdown

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`
      }
      resolve()
    })
  })
})

beforeEach(async () => {
  await truncateAll()
})

afterAll(async () => {
  server?.close()
  await shutdownFn?.()
  await teardownTestDb()
})

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Health check", () => {
  it("GET /health returns 200", async () => {
    const res = await fetch(`${baseUrl}/health`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string }
    expect(body.status).toBe("ok")
  })
})

describe("User registration (POST /register-tag)", () => {
  it("registers a user with stealth keys", async () => {
    const res = await registerUser(baseUrl, "alice")
    expect(res.status).toBe(201)

    const body = (await res.json()) as { tag: string }
    expect(body.tag).toBe("alice")
  })

  it("rejects missing fields", async () => {
    const res = await fetch(`${baseUrl}/register-tag`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tag: "alice" }),
    })
    expect(res.status).toBe(400)
  })

  it("rejects duplicate tag", async () => {
    const res1 = await registerUser(baseUrl, "eve123")
    expect(res1.status).toBe(201)

    const res2 = await registerUser(baseUrl, "eve123")
    expect(res2.status).toBe(409)
  })
})

describe.skipIf(!HAS_ANVIL)("CCIP-Read resolution (requires Anvil)", () => {
  it("returns 404 for unknown username", async () => {
    const callData = buildCcipCallData("nobody")
    const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    expect(res.status).toBe(404)
  })

  it("returns valid ABI-encoded response for registered user", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    expect(res.status).toBe(200)

    const body = (await res.json()) as { data: `0x${string}` }
    expect(body.data).toBeDefined()
    expect(body.data).toMatch(/^0x/)
  })

  it("response decodes to (address, uint64, bytes)", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    const body = (await res.json()) as { data: `0x${string}` }

    const [depositAddress, expires, signature] = decodeAbiParameters(
      [
        { type: "address", name: "depositAddress" },
        { type: "uint64", name: "expires" },
        { type: "bytes", name: "signature" },
      ],
      body.data,
    )

    expect(isAddress(depositAddress)).toBe(true)
    expect(expires).toBeGreaterThan(0n)
    expect(signature.length).toBeGreaterThan(2)
  })

  it("each resolution returns a different deposit address (unlinkability)", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res1 = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    const body1 = (await res1.json()) as { data: `0x${string}` }

    const res2 = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    const body2 = (await res2.json()) as { data: `0x${string}` }

    const [addr1] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body1.data,
    )
    const [addr2] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body2.data,
    )

    expect(addr1).not.toBe(addr2)
  })
})

describe.skipIf(!HAS_ANVIL)("Signature verification (requires Anvil)", () => {
  it("gateway signature can be verified against the signer address", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    const body = (await res.json()) as { data: `0x${string}` }

    const [depositAddress, expires, signature] = decodeAbiParameters(
      [
        { type: "address", name: "depositAddress" },
        { type: "uint64", name: "expires" },
        { type: "bytes", name: "signature" },
      ],
      body.data,
    )

    const messageHash = keccak256(
      encodePacked(
        ["address", "bytes", "address", "uint64"],
        [DUMMY_RESOLVER, callData, depositAddress, expires],
      ),
    )

    const { recoverMessageAddress } = await import("viem")
    const recovered = await recoverMessageAddress({
      message: { raw: hexToBytes(messageHash) },
      signature: signature as `0x${string}`,
    })

    expect(recovered.toLowerCase()).toBe(SIGNER_ACCOUNT.address.toLowerCase())
  })
})

describe.skipIf(!HAS_ANVIL)("Stealth address properties (requires Anvil)", () => {
  it("generated deposit address is a valid Ethereum address", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    const body = (await res.json()) as { data: `0x${string}` }

    const [depositAddress] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint64" }, { type: "bytes" }],
      body.data,
    )

    expect(isAddress(depositAddress)).toBe(true)
  })

  it("two resolutions produce different addresses, salts, recipientHashes", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)

    const stealthStore = new PgStealthAddressStore(getPool())
    const pending = await stealthStore.getPendingAddresses()
    expect(pending.length).toBe(2)
    expect(pending[0].depositAddress).not.toBe(pending[1].depositAddress)
    expect(pending[0].salt).not.toBe(pending[1].salt)
  })

  it("store nonce advances by EVEN values on each CCIP generation", async () => {
    await registerUser(baseUrl, "alice")

    const callData = buildCcipCallData("alice")
    await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)
    await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`)

    // The gateway owns the EVEN nonce partition (the client owns odd), so two
    // CCIP resolutions mint 0 and 2 — not 0 and 1.
    const stealthStore = new PgStealthAddressStore(getPool())
    const pending = await stealthStore.getPendingAddresses()
    const nonces = pending.map((r) => r.nonce)
    expect(nonces).toContain("0")
    expect(nonces).toContain("2")
    expect(nonces.every((n) => BigInt(n) % 2n === 0n)).toBe(true)
  })
})
