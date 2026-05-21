/**
 * BTT — createDepositStatusRouter GET /:depositAddress
 *
 * Branch Tree Test covering every path through the deposit-status route handler:
 *   - Invalid depositAddress (Zod params validation)
 *   - Store lookup (not found)
 *   - Record status: failed, no sweepJobId (detecting)
 *   - Relayer proxy: 404, non-ok, network error, ok with phase translation
 *   - Unexpected error
 *
 * IStealthAddressStore is injected directly. Global fetch is mocked for relayer calls.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createDepositStatusRouter } from "../../../src/routes/depositStatus.js"
import type { GatewayConfig } from "../../../src/utils/config.js"
import type { IStealthAddressStore, StealthAddressRecord } from "../../../src/stores/IStealthAddressStore.js"

// ── Mock IStealthAddressStore ───────────────────────────────────────────────

const mockGetAddress = vi.fn<[string], Promise<StealthAddressRecord | null>>()
const mockStealthStore = { getAddress: mockGetAddress } as unknown as IStealthAddressStore

// ── Test constants ──────────────────────────────────────────────────────────

const VALID_ADDRESS = "0x" + "aa".repeat(20)
const TEST_RELAYER_URL = "http://localhost:9999"
const TEST_JOB_ID = "job-123"
const FUNDING_TX_HASH = "0x" + "ff".repeat(32)
const FUNDING_FROM_ADDRESS = "0x" + "ee".repeat(20)
const SWEEP_TX_HASH = "0x" + "11".repeat(32)
const CLAIM_TX_HASH = "0x" + "22".repeat(32)

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

const BASE_CONFIG: GatewayConfig = {
  signerPrivateKey: DUMMY_KEY,
  l1RpcUrl: "",
  l1ChainId: 0n,
  rollupId: "test-rollup",
  factoryAddress: DUMMY_HEX,
  portalAddress: DUMMY_HEX,
  tokenAddress: DUMMY_HEX,
  relayerUrl: TEST_RELAYER_URL,
  port: 0,
  responseTtl: 0,
  sweepPollInterval: 999_999_999,
  sweepStaleAfterMs: 999_999_999,
  sweepReconcileInterval: 999_999_999,
  resolverAddress: DUMMY_HEX,
  APP_ATTEST_ENABLED: false,
  IS_TEST_MODE: true,
  TAG_RESOLVER_ONLY: false,
    SWEEP_POLLER_ENABLED: false,
}

const BASE_RECORD: StealthAddressRecord = {
  depositAddress: VALID_ADDRESS as `0x${string}`,
  salt: "0x" + "00".repeat(32) as `0x${string}`,
  recipientHash: "0x" + "00".repeat(32) as `0x${string}`,
  refundAddress: DUMMY_HEX as `0x${string}`,
  ephemeralPublicKey: "0x" + "00".repeat(33) as `0x${string}`,
  sharedSecret: "0",
  stealthTag: "0x" + "00".repeat(32) as `0x${string}`,
  nonce: "0",
  recipient: "0x" + "00".repeat(32) as `0x${string}`,
  username: "alice",
  status: "pending",
  createdAt: Date.now(),
}

// ── Server ──────────────────────────────────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  app.use("/", createDepositStatusRouter(BASE_CONFIG, mockStealthStore))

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
  vi.restoreAllMocks()
})

// ── Helpers ─────────────────────────────────────────────────────────────────

const originalFetch = globalThis.fetch

function get(depositAddress: string) {
  return originalFetch(`${baseUrl}/${encodeURIComponent(depositAddress)}`)
}

function mockRelayer(status: number, body: object) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url
    if (url.startsWith(TEST_RELAYER_URL)) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      })
    }
    return originalFetch(input, init)
  })
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createDepositStatusRouter GET /:depositAddress", () => {
  // ── Invalid depositAddress ─────────────────────────────────────────────

  describe("given depositAddress param is invalid", () => {
    describe("when depositAddress has no 0x prefix", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("aa".repeat(20))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid depositAddress"))).toBe(
          true,
        )
      })
    })

    describe("when depositAddress is too short", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x" + "aa".repeat(10))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when depositAddress is too long", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x" + "aa".repeat(21))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when depositAddress contains non-hex characters", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x" + "gg".repeat(20))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when depositAddress contains SQL injection attempt", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x'; DROP TABLE users;--")
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  // ── Valid address, not found ───────────────────────────────────────────

  describe("given depositAddress is valid but not found in store", () => {
    beforeEach(() => {
      mockGetAddress.mockResolvedValue(null)
    })

    it("should respond 404 with unknown deposit address error", async () => {
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(404)
      const body = await res.json()
      expect(body.error).toContain("Unknown deposit address")
    })
  })

  // ── Record: terminal failed ───────────────────────────────────────────

  describe("given record exists with status failed", () => {
    it("should respond 200 with phase failed", async () => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        status: "failed",
        sweepJobId: TEST_JOB_ID,
      })
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.phase).toBe("failed")
      expect(body.error).toContain("retries exhausted")
      expect(body.jobId).toBe(TEST_JOB_ID)
    })

    it("should include funding fields when present", async () => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        status: "failed",
        fundingTxHash: "0x" + "ff".repeat(32) as `0x${string}`,
        fundingFromAddress: "0x" + "ee".repeat(20) as `0x${string}`,
        fundingAmount: "1000000",
      })
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.phase).toBe("failed")
      expect(body.fundingTxHash).toBe("0x" + "ff".repeat(32))
      expect(body.fundingFromAddress).toBe("0x" + "ee".repeat(20))
      expect(body.fundingAmount).toBe("1000000")
    })
  })

  // ── Record: no sweepJobId (detecting) ─────────────────────────────────

  describe("given record exists with no sweepJobId", () => {
    it("should respond 200 with phase detecting", async () => {
      mockGetAddress.mockResolvedValue({ ...BASE_RECORD })
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.phase).toBe("detecting")
      expect(body.depositAddress).toBe(VALID_ADDRESS)
    })

    it("should include funding fields when present", async () => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        fundingTxHash: "0x" + "ff".repeat(32) as `0x${string}`,
        fundingFromAddress: "0x" + "ee".repeat(20) as `0x${string}`,
        fundingAmount: "500000",
      })
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.phase).toBe("detecting")
      expect(body.fundingTxHash).toBe("0x" + "ff".repeat(32))
      expect(body.fundingAmount).toBe("500000")
    })

    it("should respond 200 with phase done when a legacy swept record lost its jobId", async () => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        status: "swept",
        fundingTxHash: FUNDING_TX_HASH as `0x${string}`,
        fundingFromAddress: FUNDING_FROM_ADDRESS as `0x${string}`,
        fundingAmount: "30000000",
      })
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual(
        expect.objectContaining({
          depositAddress: VALID_ADDRESS,
          phase: "done",
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDING_FROM_ADDRESS,
          fundingAmount: "30000000",
        }),
      )
      expect(body.jobId).toBeUndefined()
    })
  })

  // ── Record: has sweepJobId (relayer proxy) ────────────────────────────

  describe("given record exists with a sweepJobId", () => {
    beforeEach(() => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        status: "sweeping",
        sweepJobId: TEST_JOB_ID,
      })
    })

    describe("when relayer returns 404", () => {
      it("should respond 200 with phase detecting", async () => {
        mockRelayer(404, { error: "Job not found" })
        const res = await get(VALID_ADDRESS)
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.phase).toBe("detecting")
        expect(body.jobId).toBe(TEST_JOB_ID)
      })
    })

    describe("when relayer returns non-ok status", () => {
      it("should respond 200 with phase stalled and relayer status in error", async () => {
        mockRelayer(503, { error: "Service unavailable" })
        const res = await get(VALID_ADDRESS)
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.phase).toBe("stalled")
        expect(body.error).toContain("Relayer returned 503")
      })
    })

    describe("when relayer fetch throws network error", () => {
      it("should respond 200 with phase stalled and error message", async () => {
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : (input as Request).url
          if (url.startsWith(TEST_RELAYER_URL)) {
            throw new Error("ECONNREFUSED")
          }
          return originalFetch(input, init)
        })
        const res = await get(VALID_ADDRESS)
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.phase).toBe("stalled")
        expect(body.error).toContain("ECONNREFUSED")
      })
    })

    describe("when relayer returns ok", () => {
      describe("when job status is done", () => {
        it("should respond 200 with phase done and tx hashes", async () => {
          mockRelayer(200, {
            status: "done",
            result: {
              sweepTxHash: "0x" + "11".repeat(32),
              claimTxHash: "0x" + "22".repeat(32),
              amount: "1000000",
            },
          })
          const res = await get(VALID_ADDRESS)
          expect(res.status).toBe(200)
          const body = await res.json()
          expect(body.phase).toBe("done")
          expect(body.sweepTxHash).toBe("0x" + "11".repeat(32))
          expect(body.claimTxHash).toBe("0x" + "22".repeat(32))
          expect(body.amount).toBe("1000000")
        })
      })

      describe("when job status is failed", () => {
        it("should respond 200 with phase stalled not terminal failed", async () => {
          mockRelayer(200, { status: "failed", error: "tx reverted" })
          const res = await get(VALID_ADDRESS)
          expect(res.status).toBe(200)
          const body = await res.json()
          expect(body.phase).toBe("stalled")
          expect(body.error).toBe("tx reverted")
        })
      })

      describe("when job phase is claiming", () => {
        it("should respond 200 with phase claiming", async () => {
          mockRelayer(200, { status: "running", phase: "claiming" })
          const res = await get(VALID_ADDRESS)
          expect(res.status).toBe(200)
          const body = await res.json()
          expect(body.phase).toBe("claiming")
        })
      })

      describe("when job is in any other state", () => {
        it("should respond 200 with phase sweeping", async () => {
          mockRelayer(200, { status: "running", phase: "sweeping" })
          const res = await get(VALID_ADDRESS)
          expect(res.status).toBe(200)
          const body = await res.json()
          expect(body.phase).toBe("sweeping")
        })
      })
    })
  })

  describe("mobile polling contract", () => {
    it("returns funding fields and sequential sweep phases for the mobile deposit poller", async () => {
      mockGetAddress.mockResolvedValue({
        ...BASE_RECORD,
        status: "sweeping",
        sweepJobId: TEST_JOB_ID,
        fundingTxHash: FUNDING_TX_HASH as `0x${string}`,
        fundingFromAddress: FUNDING_FROM_ADDRESS as `0x${string}`,
        fundingAmount: "25000000",
      })

      const relayerBodies = [
        { status: "running", phase: "sweeping" },
        {
          status: "running",
          phase: "claiming",
          result: { sweepTxHash: SWEEP_TX_HASH },
        },
        {
          status: "done",
          result: {
            sweepTxHash: SWEEP_TX_HASH,
            claimTxHash: CLAIM_TX_HASH,
            amount: "25000000",
          },
        },
      ]
      let relayerCall = 0
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url
        if (url.startsWith(TEST_RELAYER_URL)) {
          const body = relayerBodies[relayerCall++]
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        return originalFetch(input, init)
      })

      const sweepingRes = await get(VALID_ADDRESS)
      expect(sweepingRes.status).toBe(200)
      const sweeping = await sweepingRes.json()
      expect(sweeping).toEqual(
        expect.objectContaining({
          depositAddress: VALID_ADDRESS,
          jobId: TEST_JOB_ID,
          phase: "sweeping",
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDING_FROM_ADDRESS,
          fundingAmount: "25000000",
        }),
      )

      const claimingRes = await get(VALID_ADDRESS)
      expect(claimingRes.status).toBe(200)
      const claiming = await claimingRes.json()
      expect(claiming).toEqual(
        expect.objectContaining({
          jobId: TEST_JOB_ID,
          phase: "claiming",
          sweepTxHash: SWEEP_TX_HASH,
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDING_FROM_ADDRESS,
          fundingAmount: "25000000",
        }),
      )

      const doneRes = await get(VALID_ADDRESS)
      expect(doneRes.status).toBe(200)
      const done = await doneRes.json()
      expect(done).toEqual(
        expect.objectContaining({
          jobId: TEST_JOB_ID,
          phase: "done",
          sweepTxHash: SWEEP_TX_HASH,
          claimTxHash: CLAIM_TX_HASH,
          amount: "25000000",
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDING_FROM_ADDRESS,
          fundingAmount: "25000000",
        }),
      )
      expect(relayerCall).toBe(3)
    })
  })

  // ── Unexpected error ──────────────────────────────────────────────────

  describe("given an unexpected error is thrown", () => {
    it("should respond 500 with the error message", async () => {
      mockGetAddress.mockRejectedValue(new Error("disk read failure"))
      const res = await get(VALID_ADDRESS)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe("disk read failure")
    })
  })
})
