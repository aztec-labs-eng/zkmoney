/**
 * BTT — createResolveXmtpRouter GET /:xmtpAddress
 *
 * Branch Tree Test covering every path through the resolve-xmtp route:
 *   - Invalid address (Zod params validation)
 *   - Not found (404)
 *   - Found (200 with full bundle)
 *   - Case-insensitive lookup
 *   - Missing xmtp_inbox_id is rendered as null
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
const TEST_TPK = "0x" + "a1".repeat(32)
const TEST_ROLLUP = "test-rollup"

const RESOLUTION: XmtpResolution = {
  tag: "alice",
  l2Address: TEST_L2,
  rollupId: TEST_ROLLUP,
  taggingPublicKey: TEST_TPK,
  xmtpAddress: TEST_XMTP,
  xmtpInboxId: "inbox-alice-0001",
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockResolveByXmtpAddress = vi.fn<[string], Promise<XmtpResolution | undefined>>()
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

function get(addr: string) {
  return fetch(`${baseUrl}/${encodeURIComponent(addr)}`)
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

    it("should respond 200 with the full identity bundle", async () => {
      const res = await get(TEST_XMTP)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.tag).toBe("alice")
      expect(body.l2Address).toBe(TEST_L2)
      expect(body.rollupId).toBe(TEST_ROLLUP)
      expect(body.taggingPublicKey).toBe(TEST_TPK)
      expect(body.xmtpAddress).toBe(TEST_XMTP)
      expect(body.xmtpInboxId).toBe("inbox-alice-0001")
    })

    it("passes the mixed-case input through to the store for case-insensitive lookup", async () => {
      // 0x prefix stays lowercase per regex; the 40-hex body can be mixed case.
      const mixed = "0x" + TEST_XMTP.slice(2).toUpperCase()
      await get(mixed)
      expect(mockResolveByXmtpAddress).toHaveBeenCalledWith(mixed)
    })

    it("renders null xmtpInboxId when the store has none", async () => {
      mockResolveByXmtpAddress.mockResolvedValueOnce({
        ...RESOLUTION,
        xmtpInboxId: undefined,
      })
      const res = await get(TEST_XMTP)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.xmtpInboxId).toBeNull()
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
