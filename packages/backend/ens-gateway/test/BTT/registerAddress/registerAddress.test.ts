/**
 * BTT — createRegisterAddressRouter POST /register-address
 *
 * Covers every branch through the registration handler with all dependencies
 * mocked (no DB). Two routers are mounted: one in IS_TEST_MODE (signature check
 * bypassed) to exercise the nonce/rollup/derive/cap branches, and one with
 * IS_TEST_MODE off to exercise real signature verification.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"
import { hexToBytes } from "@noble/hashes/utils"
import { secp256k1 } from "@noble/curves/secp256k1"

import { createRegisterAddressRouter } from "../../../src/routes/registerAddress.js"
import { signAddressRegistration } from "../../../src/utils/registerAddress.js"
import type { GatewayConfig } from "../../../src/utils/config.js"
import type { IUserStore, TagResolution } from "../../../src/stores/IUserStore.js"
import type {
  IStealthAddressStore,
  StealthAddressPersistResult,
} from "../../../src/stores/IStealthAddressStore.js"
import type {
  DerivedStealthFields,
  StealthAddressService,
} from "../../../src/services/StealthAddressService.js"

// ── Constants ────────────────────────────────────────────────────────────────

const ROLLUP_ID = "test-rollup"
const TAG = "alice"
const L2_ADDRESS = `0x${"aa".repeat(32)}`
const DERIVED_ADDR = "0x30B921732AD05845B9fbaD50972ecc67a4D963e0" // checksummed
const REFUND_ADDR = `0x${"cd".repeat(20)}`

// Spending key the resolved user "owns": priv 7 -> this compressed pubkey.
const PRIV = hexToBytes("0000000000000000000000000000000000000000000000000000000000000007")
const SPENDING_PUB = `0x${Buffer.from(secp256k1.getPublicKey(PRIV, true)).toString("hex")}`

const FULL_RESOLUTION: TagResolution = {
  l2Address: L2_ADDRESS,
  rollupId: ROLLUP_ID,
  taggingPublicKey: `0x${"a1".repeat(32)}`,
  spendingPublicKey: SPENDING_PUB,
  viewingKeyNodeXpriv: "xprv-test",
  refundBasePublicKey: `0x${"cc".repeat(33)}`,
}

const DERIVED: DerivedStealthFields = {
  depositAddress: DERIVED_ADDR as `0x${string}`,
  salt: `0x${"11".repeat(32)}`,
  recipientHash: `0x${"22".repeat(32)}`,
  refundAddress: REFUND_ADDR as `0x${string}`,
  ephemeralPublicKey: `0x${"03".repeat(33)}`,
  sharedSecret: 123n,
}

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockResolveTag = vi.fn<[string, string], Promise<TagResolution | undefined>>()
const userStore = { resolveTag: mockResolveTag } as unknown as IUserStore

const mockDeriveAt = vi.fn<unknown[], Promise<DerivedStealthFields>>()
const stealthService = { deriveAt: mockDeriveAt } as unknown as StealthAddressService

const mockGetAddress = vi.fn()
const mockCountUnswept = vi.fn<[string], Promise<number>>()
const mockAddAddress = vi.fn<unknown[], Promise<StealthAddressPersistResult>>()
const stealthStore = {
  getAddress: mockGetAddress,
  countUnswept: mockCountUnswept,
  addAddress: mockAddAddress,
} as unknown as IStealthAddressStore

function cfg(isTestMode: boolean): GatewayConfig {
  return { rollupId: ROLLUP_ID, IS_TEST_MODE: isTestMode } as unknown as GatewayConfig
}

// ── Server (two routers: test-mode + auth) ────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use("/tm", createRegisterAddressRouter(userStore, stealthService, stealthStore, cfg(true)))
  app.use("/auth", createRegisterAddressRouter(userStore, stealthService, stealthStore, cfg(false)))

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${(server.address() as { port: number }).port}`
      resolve()
    })
  })
})

afterAll(() => server?.close())

beforeEach(() => {
  vi.clearAllMocks()
  // Happy-path defaults; individual tests override.
  mockResolveTag.mockResolvedValue(FULL_RESOLUTION)
  mockDeriveAt.mockResolvedValue(DERIVED)
  mockGetAddress.mockResolvedValue(null)
  mockCountUnswept.mockResolvedValue(0)
  mockAddAddress.mockResolvedValue({ status: "pending", inserted: true })
})

// ── Helpers ────────────────────────────────────────────────────────────────

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    tag: TAG,
    addressNonce: "1",
    depositAddress: DERIVED_ADDR,
    rollupId: ROLLUP_ID,
    timestamp: nowSeconds(),
    signature: `0x${"ab".repeat(65)}`, // placeholder (ignored in test mode)
    ...overrides,
  }
}

function post(path: string, body: unknown) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

// ── Tests (test mode: signature bypassed) ─────────────────────────────────────

describe("POST /register-address (IS_TEST_MODE — signature bypassed)", () => {
  it("rejects an even nonce with EVEN_NONCE", async () => {
    const res = await post("/tm", baseBody({ addressNonce: "2" }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("EVEN_NONCE")
  })

  it("rejects a stale timestamp with STALE_TIMESTAMP", async () => {
    const res = await post("/tm", baseBody({ timestamp: nowSeconds() - 10_000 }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("STALE_TIMESTAMP")
  })

  it("rejects a rollupId mismatch distinctly (not a generic not-found)", async () => {
    const res = await post("/tm", baseBody({ rollupId: "other-rollup" }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("ROLLUP_MISMATCH")
  })

  it("returns TAG_NOT_FOUND when the tag does not resolve", async () => {
    mockResolveTag.mockResolvedValue(undefined)
    const res = await post("/tm", baseBody())
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe("TAG_NOT_FOUND")
  })

  it("returns MISSING_STEALTH_KEYS when the tag has no stealth keys", async () => {
    mockResolveTag.mockResolvedValue({
      l2Address: L2_ADDRESS,
      rollupId: ROLLUP_ID,
      taggingPublicKey: `0x${"a1".repeat(32)}`,
    })
    const res = await post("/tm", baseBody())
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("MISSING_STEALTH_KEYS")
  })

  it("rejects when re-derivation does not match the claimed address (ADDRESS_MISMATCH)", async () => {
    mockDeriveAt.mockResolvedValue({ ...DERIVED, depositAddress: `0x${"99".repeat(20)}` })
    const res = await post("/tm", baseBody())
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("ADDRESS_MISMATCH")
    expect(mockAddAddress).not.toHaveBeenCalled()
  })

  it("matches the claimed address case-insensitively", async () => {
    const res = await post("/tm", baseBody({ depositAddress: DERIVED_ADDR.toLowerCase() }))
    expect(res.status).toBe(200)
  })

  it("enforces the per-tag outstanding cap with TOO_MANY_PENDING", async () => {
    mockCountUnswept.mockResolvedValue(20)
    const res = await post("/tm", baseBody())
    expect(res.status).toBe(429)
    expect((await res.json()).code).toBe("TOO_MANY_PENDING")
  })

  it("does NOT count the cap when re-registering an already-watched address", async () => {
    mockGetAddress.mockResolvedValue({ depositAddress: DERIVED_ADDR, status: "pending" })
    mockCountUnswept.mockResolvedValue(999) // would exceed the cap if checked
    mockAddAddress.mockResolvedValue({ status: "pending", inserted: false })

    const res = await post("/tm", baseBody())
    expect(res.status).toBe(200)
    expect(mockCountUnswept).not.toHaveBeenCalled()
  })

  it("persists the gateway-derived row and returns { depositAddress, status }", async () => {
    const res = await post("/tm", baseBody())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ depositAddress: DERIVED_ADDR, status: "pending" })

    // The persisted record is built from the GATEWAY's derived fields, not client input.
    const record = mockAddAddress.mock.calls[0][0] as Record<string, unknown>
    expect(record.depositAddress).toBe(DERIVED_ADDR)
    expect(record.refundAddress).toBe(REFUND_ADDR)
    expect(record.recipientHash).toBe(DERIVED.recipientHash)
    expect(record.nonce).toBe("1")
    expect(record.username).toBe(TAG)
    expect(record.status).toBe("pending")
  })

  it("rejects a malformed body with a validation error", async () => {
    const res = await post("/tm", baseBody({ depositAddress: "not-an-address" }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("Validation failed")
  })
})

// ── Tests (auth mode: real signature verification) ────────────────────────────

describe("POST /register-address (signature verification)", () => {
  function signedBody(privForSig: Uint8Array, expectedPub: string) {
    const timestamp = nowSeconds()
    const signature = signAddressRegistration(
      { tag: TAG, addressNonce: 1n, depositAddress: DERIVED_ADDR, rollupId: ROLLUP_ID, timestamp },
      privForSig,
      expectedPub as `0x${string}`,
    )
    return baseBody({ timestamp, signature })
  }

  it("accepts a signature from the resolved tag's spending key", async () => {
    const res = await post("/auth", signedBody(PRIV, SPENDING_PUB))
    expect(res.status).toBe(200)
  })

  it("rejects a signature from a different key with INVALID_SIGNATURE", async () => {
    const attackerPriv = hexToBytes(
      "0000000000000000000000000000000000000000000000000000000000000009",
    )
    const attackerPub = `0x${Buffer.from(secp256k1.getPublicKey(attackerPriv, true)).toString("hex")}`
    // Attacker signs the victim's exact message with their own key…
    const res = await post("/auth", signedBody(attackerPriv, attackerPub))
    // …but the gateway verifies against the RESOLVED victim key → rejected.
    expect(res.status).toBe(401)
    expect((await res.json()).code).toBe("INVALID_SIGNATURE")
  })
})
