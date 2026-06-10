/**
 * BTT — createPendingSweepsRouter GET /pending-sweeps
 *
 * Branch Tree Test for the public unswept-address feed:
 *   - Empty store → empty intents
 *   - Records present → exactly the public-param allowlist, resolver +
 *     signature forward-compat fields populated
 *   - PRIVACY: none of the deanonymisation fields (sharedSecret, recipient,
 *     nonce, ephemeralPublicKey, username, funding details) appear anywhere in
 *     the response — the whole reason this endpoint exists (proposal §13 #2)
 *   - Store throws → 500
 *
 * IStealthAddressStore is injected directly.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createPendingSweepsRouter, cachedLoader } from "../../../src/routes/pendingSweeps.js"
import type { GatewayConfig } from "../../../src/utils/config.js"
import type { IStealthAddressStore, StealthAddressRecord } from "../../../src/stores/IStealthAddressStore.js"

// ── Mock IStealthAddressStore ───────────────────────────────────────────────

const mockGetPendingAddresses = vi.fn<[], Promise<StealthAddressRecord[]>>()
const mockStealthStore = {
  getPendingAddresses: mockGetPendingAddresses,
} as unknown as IStealthAddressStore

// ── Test constants ──────────────────────────────────────────────────────────

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`
const RESOLVER_ADDRESS = ("0x" + "cd".repeat(20)) as `0x${string}`

const BASE_CONFIG: GatewayConfig = {
  signerPrivateKey: DUMMY_KEY,
  l1RpcUrl: "",
  l1ChainId: 0n,
  rollupId: "test-rollup",
  factoryAddress: DUMMY_HEX,
  portalAddress: DUMMY_HEX,
  tokenAddress: DUMMY_HEX,
  relayerUrl: "http://localhost:9999",
  port: 0,
  responseTtl: 0,
  sweepStaleAfterMs: 999_999_999,
  sweepReconcileInterval: 999_999_999,
  resolverAddress: RESOLVER_ADDRESS,
  APP_ATTEST_ENABLED: false,
  IS_TEST_MODE: true,
  TAG_RESOLVER_ONLY: false,
  SWEEP_POLLER_ENABLED: false,
}

// Distinctive sentinels in every PRIVATE field, so we can assert none leak.
const SECRET_SENTINELS = {
  ephemeralPublicKey: ("0x" + "e1".repeat(33)) as `0x${string}`,
  sharedSecret: "SHARED_SECRET_SENTINEL",
  nonce: "424242",
  recipient: ("0x" + "9a".repeat(32)) as `0x${string}`,
  username: "alice-secret-username",
  fundingTxHash: ("0x" + "ff".repeat(32)) as `0x${string}`,
  fundingFromAddress: ("0x" + "ee".repeat(20)) as `0x${string}`,
  fundingAmount: "1000000",
}

function recordAt(i: number): StealthAddressRecord {
  return {
    depositAddress: ("0x" + i.toString(16).padStart(2, "0").repeat(20)) as `0x${string}`,
    salt: ("0x" + (i + 1).toString(16).padStart(2, "0").repeat(32)) as `0x${string}`,
    recipientHash: ("0x" + (i + 2).toString(16).padStart(2, "0").repeat(32)) as `0x${string}`,
    refundAddress: ("0x" + (i + 3).toString(16).padStart(2, "0").repeat(20)) as `0x${string}`,
    status: "pending",
    createdAt: Date.now(),
    ...SECRET_SENTINELS,
  }
}

const PUBLIC_KEYS = [
  "resolver",
  "depositAddress",
  "salt",
  "recipientHash",
  "refundAddress",
  "signature",
].sort()

// ── Server ──────────────────────────────────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  // cacheTtlMs: 0 — each test sets a different mock return, so caching off.
  app.use("/pending-sweeps", createPendingSweepsRouter(BASE_CONFIG, mockStealthStore, { cacheTtlMs: 0 }))

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      baseUrl = `http://localhost:${addr.port}`
      resolve()
    })
  })
})

afterAll(() => {
  server?.close()
})

beforeEach(() => {
  vi.clearAllMocks()
})

function get() {
  return fetch(`${baseUrl}/pending-sweeps`)
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createPendingSweepsRouter GET /pending-sweeps", () => {
  describe("given the store has no pending addresses", () => {
    it("should respond 200 with an empty intents array", async () => {
      mockGetPendingAddresses.mockResolvedValue([])

      const res = await get()
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ intents: [] })
    })
  })

  describe("given the store has pending addresses", () => {
    beforeEach(() => {
      mockGetPendingAddresses.mockResolvedValue([recordAt(1), recordAt(2)])
    })

    it("should expose exactly the public-param allowlist per intent", async () => {
      const res = await get()
      expect(res.status).toBe(200)
      const body = (await res.json()) as { intents: Record<string, unknown>[] }

      expect(body.intents).toHaveLength(2)
      for (const intent of body.intents) {
        expect(Object.keys(intent).sort()).toEqual(PUBLIC_KEYS)
      }
    })

    it("should map the public fields and the forward-compat resolver/signature", async () => {
      const res = await get()
      const body = (await res.json()) as { intents: Record<string, unknown>[] }
      const r1 = recordAt(1)

      expect(body.intents[0]).toEqual({
        resolver: RESOLVER_ADDRESS,
        depositAddress: r1.depositAddress,
        salt: r1.salt,
        recipientHash: r1.recipientHash,
        refundAddress: r1.refundAddress,
        signature: "",
      })
    })

    it("should NOT leak any privacy-sensitive field (the deanonymisation set)", async () => {
      const res = await get()
      const raw = await res.text()

      // Sentinels planted in every private field must be absent from the wire.
      for (const sentinel of Object.values(SECRET_SENTINELS)) {
        expect(raw).not.toContain(sentinel)
      }
      // And none of the private keys should appear either. Match the JSON key
      // form (`"key":`) so `recipient` doesn't false-positive on the public
      // `recipientHash`.
      for (const key of ["sharedSecret", "recipient", "nonce", "ephemeralPublicKey", "username", "fundingTxHash", "fundingFromAddress", "fundingAmount"]) {
        expect(raw).not.toContain(`"${key}":`)
      }
    })
  })

  describe("given the store throws", () => {
    it("should respond 500 without leaking the error", async () => {
      mockGetPendingAddresses.mockRejectedValue(new Error("db down"))

      const res = await get()
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: "failed to load pending sweeps" })
    })
  })
})

describe("cachedLoader", () => {
  it("serves from cache within the TTL — one underlying call per window", async () => {
    const load = vi.fn(async () => "v")
    const get = cachedLoader(load, 1000, () => 0) // frozen clock inside the window
    await get()
    await get()
    await get()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("single-flights concurrent misses into one underlying call", async () => {
    let resolve!: (v: string) => void
    const load = vi.fn(() => new Promise<string>((r) => (resolve = r)))
    const get = cachedLoader(load, 1000, () => 0)
    const a = get()
    const b = get() // concurrent — same in-flight call
    resolve("v")
    expect(await a).toBe("v")
    expect(await b).toBe("v")
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("re-loads after the TTL expires", async () => {
    let clock = 0
    const load = vi.fn(async () => "v")
    const get = cachedLoader(load, 1000, () => clock)
    await get()
    clock = 1001
    await get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("does not cache when ttl <= 0", async () => {
    const load = vi.fn(async () => "v")
    const get = cachedLoader(load, 0, () => 0)
    await get()
    await get()
    expect(load).toHaveBeenCalledTimes(2)
  })
})
