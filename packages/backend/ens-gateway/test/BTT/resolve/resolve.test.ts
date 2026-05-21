/**
 * BTT — createResolveRouter GET /:sender/:data
 *
 * Branch Tree Test covering every path through the CCIP-Read resolve route:
 *   - Invalid params (Zod: sender format, data hex)
 *   - Malformed callData (ABI decode failure)
 *   - User not found / missing stealth keys → 404
 *   - Full success path: stealth generation + signing + ABI response
 *   - Unexpected error → 500
 *
 * viem's createPublicClient is mocked to control l1Client.getBlock().
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createResolveRouter } from "../../../src/routes/resolve.js"
import { buildCcipCallData } from "../../../src/utils/dnsName.js"
import type { IUserStore, TagResolution } from "../../../src/stores/IUserStore.js"
import type { StealthAddressService } from "../../../src/services/StealthAddressService.js"
import type { SigningService } from "../../../src/services/SigningService.js"
import type { GatewayConfig } from "../../../src/utils/config.js"
import { L1_RPC_URL } from "@obsidion/core/constants"

// ── Mock viem's createPublicClient ──────────────────────────────────────────

const mockGetBlock = vi.fn()

vi.mock("viem", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    createPublicClient: () => ({
      getBlock: mockGetBlock,
    }),
  }
})

// ── Test constants ──────────────────────────────────────────────────────────

const VALID_SENDER = "0x" + "ab".repeat(20)
const VALID_CALL_DATA = buildCcipCallData("alice")
const TEST_DEPOSIT_ADDRESS = "0x" + "dd".repeat(20)
const TEST_SIGNATURE = "0x" + "ee".repeat(65)
const TEST_ROLLUP = "test-rollup"

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

const CONFIG: GatewayConfig = {
  signerPrivateKey: DUMMY_KEY,
  l1RpcUrl: L1_RPC_URL.LOCAL,
  l1ChainId: 0n,
  rollupId: TEST_ROLLUP,
  factoryAddress: DUMMY_HEX,
  portalAddress: DUMMY_HEX,
  tokenAddress: DUMMY_HEX,
  relayerUrl: "",
  port: 0,
  responseTtl: 300,
  sweepPollInterval: 999_999_999,
  sweepStaleAfterMs: 999_999_999,
  sweepReconcileInterval: 999_999_999,
  resolverAddress: DUMMY_HEX,
  APP_ATTEST_ENABLED: false,
  IS_TEST_MODE: true,
  TAG_RESOLVER_ONLY: false,
    SWEEP_POLLER_ENABLED: false,
}

const FULL_RESOLUTION: TagResolution = {
  l2Address: "0x" + "aa".repeat(32),
  rollupId: TEST_ROLLUP,
  taggingPublicKey: "0x" + "a1".repeat(32),
  spendingPublicKey: "0x" + "bb".repeat(33),
  viewingKeyNodeXpriv: "xprv-test-key",
  refundBasePublicKey: "0x" + "cc".repeat(33),
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockResolveTag = vi.fn<[string, string], Promise<TagResolution | undefined>>()
const userStore = { resolveTag: mockResolveTag } as unknown as IUserStore

const mockGenerate = vi.fn()
const stealthService = { generate: mockGenerate } as unknown as StealthAddressService

const mockSign = vi.fn()
const signingService = { sign: mockSign } as unknown as SigningService

// ── Server ──────────────────────────────────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  app.use("/", createResolveRouter(stealthService, signingService, CONFIG, userStore))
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

// ── Helpers ─────────────────────────────────────────────────────────────────

function get(sender: string, data: string) {
  return fetch(`${baseUrl}/${encodeURIComponent(sender)}/${encodeURIComponent(data)}`)
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createResolveRouter GET /:sender/:data", () => {
  describe("given params are invalid", () => {
    describe("when sender is not a valid ethereum address", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("not-an-address", VALID_CALL_DATA)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when data contains non-hex characters", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get(VALID_SENDER, "0xZZZZ")
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  describe("given params are valid but callData is malformed", () => {
    it("should respond 500 with decode error", async () => {
      const res = await get(VALID_SENDER, "0xdeadbeef")
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBeDefined()
    })
  })

  describe("given user is not found or missing stealth keys", () => {
    beforeEach(() => {
      mockResolveTag.mockResolvedValue(undefined)
    })

    it("should respond 404 with user not found", async () => {
      const res = await get(VALID_SENDER, VALID_CALL_DATA)
      expect(res.status).toBe(404)
      const body = await res.json()
      expect(body.error).toContain("not found")
    })
  })

  describe("given user is found with stealth keys", () => {
    beforeEach(() => {
      mockResolveTag.mockResolvedValue(FULL_RESOLUTION)
      mockGenerate.mockReturnValue({ depositAddress: TEST_DEPOSIT_ADDRESS })
      mockGetBlock.mockResolvedValue({ timestamp: 1000n })
      mockSign.mockResolvedValue(TEST_SIGNATURE)
    })

    it("should generate a stealth deposit address", async () => {
      await get(VALID_SENDER, VALID_CALL_DATA)
      expect(mockGenerate).toHaveBeenCalledWith(
        FULL_RESOLUTION.spendingPublicKey,
        FULL_RESOLUTION.l2Address,
        "alice",
        FULL_RESOLUTION.viewingKeyNodeXpriv,
        FULL_RESOLUTION.refundBasePublicKey,
      )
    })

    it("should sign the response", async () => {
      await get(VALID_SENDER, VALID_CALL_DATA)
      expect(mockSign).toHaveBeenCalledWith(
        expect.any(String),
        TEST_DEPOSIT_ADDRESS,
        1000n + BigInt(CONFIG.responseTtl),
      )
    })

    it("should respond 200 with ABI-encoded data", async () => {
      const res = await get(VALID_SENDER, VALID_CALL_DATA)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.data).toBeDefined()
      expect(body.data).toMatch(/^0x/)
    })
  })

  describe("given an unexpected error is thrown", () => {
    beforeEach(() => {
      mockResolveTag.mockRejectedValue(new Error("catastrophic failure"))
    })

    it("should respond 500 with the error message", async () => {
      const res = await get(VALID_SENDER, VALID_CALL_DATA)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe("catastrophic failure")
    })
  })
})
