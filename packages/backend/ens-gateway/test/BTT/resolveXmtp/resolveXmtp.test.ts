/**
 * BTT — createResolveXmtpRouter GET /:xmtpAddress
 *
 * Branch Tree Test covering every path through the resolve-xmtp route:
 *   - Invalid address (Zod params validation)
 *   - Missing / invalid rollup query
 *   - Not found (404)
 *   - Found (200 with tag + rollup-scoped L2 binding)
 *   - Case-insensitive lookup
 *   - Unexpected error (500)
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createResolveXmtpRouter } from "../../../src/routes/resolveXmtp.js"
import type { IUserStore, XmtpResolution } from "../../../src/stores/IUserStore.js"

// ── Test constants ──────────────────────────────────────────────────────────

const TEST_XMTP = "0x" + "ef".repeat(20)
const TEST_L2 = "0x" + "aa".repeat(32)
const TEST_ROLLUP = "test-rollup"

const RESOLUTION: XmtpResolution = {
  tag: "alice",
  l2Address: TEST_L2,
  xmtpAddress: TEST_XMTP,
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockResolveByXmtpAddress = vi.fn<[string, string], Promise<XmtpResolution | undefined>>()
const userStore = {
  resolveByXmtpAddress: mockResolveByXmtpAddress,
} as unknown as IUserStore

// ── Server ──────────────────────────────────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  app.use("/", createResolveXmtpRouter(userStore))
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

function get(addr: string, rollupId: string | null = TEST_ROLLUP) {
  const query = rollupId === null ? "" : `?rollup=${encodeURIComponent(rollupId)}`
  return fetch(`${baseUrl}/${encodeURIComponent(addr)}${query}`)
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createResolveXmtpRouter GET /:xmtpAddress", () => {
  describe("given address param is invalid", () => {
    describe("when address has no 0x prefix", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("ef".repeat(20))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when address is too short", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x" + "ef".repeat(10))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when address contains non-hex characters", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("0x" + "gg".repeat(20))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  describe("given address is valid but rollup query is missing or invalid", () => {
    it("should respond 400 when rollup is missing", async () => {
      const res = await get(TEST_XMTP, null)
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toBe("Validation failed")
      expect(body.details).toEqual([
        {
          field: "rollup",
          message: "Missing or invalid query parameter: rollup",
        },
      ])
      expect(mockResolveByXmtpAddress).not.toHaveBeenCalled()
    })

    it("should respond 400 when rollup is too long", async () => {
      const res = await get(TEST_XMTP, "r".repeat(129))
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toBe("Validation failed")
      expect(body.details).toEqual([
        {
          field: "rollup",
          message: "Missing or invalid query parameter: rollup",
        },
      ])
      expect(mockResolveByXmtpAddress).not.toHaveBeenCalled()
    })
  })

  describe("given address is valid but not found", () => {
    beforeEach(() => {
      mockResolveByXmtpAddress.mockResolvedValue(undefined)
    })

    it("should respond 404", async () => {
      const res = await get(TEST_XMTP)
      expect(res.status).toBe(404)
      const body = await res.json()
      expect(body.error).toMatch(/xmtp address/i)
    })
  })

  describe("given address is found", () => {
    beforeEach(() => {
      mockResolveByXmtpAddress.mockResolvedValue(RESOLUTION)
    })

    it("should respond 200 with the tag and rollup-scoped L2 binding", async () => {
      const res = await get(TEST_XMTP)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual({
        tag: "alice",
        l2Address: TEST_L2,
        xmtpAddress: TEST_XMTP,
      })
    })

    it("passes the mixed-case input through to the store for case-insensitive lookup", async () => {
      // 0x prefix stays lowercase per regex; the 40-hex body can be mixed case.
      const mixed = "0x" + TEST_XMTP.slice(2).toUpperCase()
      await get(mixed)
      expect(mockResolveByXmtpAddress).toHaveBeenCalledWith(mixed, TEST_ROLLUP)
    })
  })

  describe("given userStore.resolveByXmtpAddress throws", () => {
    beforeEach(() => {
      mockResolveByXmtpAddress.mockRejectedValue(new Error("db connection lost"))
    })

    it("should respond 500 with the error message", async () => {
      const res = await get(TEST_XMTP)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe("db connection lost")
    })
  })
})
