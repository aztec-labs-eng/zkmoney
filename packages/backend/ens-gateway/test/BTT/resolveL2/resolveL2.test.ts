/**
 * BTT — createResolveL2Router GET /:tag
 *
 * Branch Tree Test covering every path through the resolve-l2 route:
 *   - Invalid tag (Zod params validation)
 *   - Missing rollup query param
 *   - Tag normalization (uppercase → lowercase)
 *   - Tag not found, retired, active with/without rollup address
 *   - Unexpected error
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createResolveL2Router } from "../../../src/routes/resolveL2.js"
import type { IUserStore, TagRecord, TagResolution } from "../../../src/stores/IUserStore.js"

// ── Test constants ──────────────────────────────────────────────────────────

const TEST_TAG = "alice"
const TEST_ROLLUP = "test-rollup"
const TEST_L2 = "0x" + "aa".repeat(32)
const TEST_TPK = "0x" + "a1".repeat(32)
const TEST_XMTP = "0x" + "ef".repeat(20)
const TEST_INBOX = "inbox-alice-0001"

const ACTIVE_TAG: TagRecord = {
  taggingPublicKey: TEST_TPK,
  status: "active",
}

const RETIRED_TAG: TagRecord = {
  taggingPublicKey: TEST_TPK,
  status: "retired",
  successor: "bob",
}

const RESOLUTION: TagResolution = {
  l2Address: TEST_L2,
  rollupId: TEST_ROLLUP,
  taggingPublicKey: TEST_TPK,
  xmtpAddress: TEST_XMTP,
  xmtpInboxId: TEST_INBOX,
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockGetTagStatus = vi.fn<[string], Promise<TagRecord | undefined>>()
const mockResolveTag = vi.fn<[string, string], Promise<TagResolution | undefined>>()
const userStore = {
  getTagStatus: mockGetTagStatus,
  resolveTag: mockResolveTag,
} as unknown as IUserStore

// ── Server ──────────────────────────────────────────────────────────────────

let baseUrl: string
let server: Server

beforeAll(async () => {
  const app = express()
  app.use("/", createResolveL2Router(userStore))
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

function get(tag: string, rollup?: string) {
  const url = new URL(`${baseUrl}/${encodeURIComponent(tag)}`)
  if (rollup) url.searchParams.set("rollup", rollup)
  return fetch(url.toString())
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createResolveL2Router GET /:tag", () => {
  describe("given tag param is invalid", () => {
    describe("when tag is too short", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("ab", TEST_ROLLUP)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when tag contains special characters", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("alice!@#", TEST_ROLLUP)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when tag starts with a hyphen", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await get("-alice", TEST_ROLLUP)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  describe("given tag is valid but rollup query param is missing", () => {
    it("should respond 400 with missing rollup error", async () => {
      const res = await get(TEST_TAG)
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toContain("rollup")
    })
  })

  describe("given tag normalizes uppercase and passes validation", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(ACTIVE_TAG)
      mockResolveTag.mockResolvedValue(RESOLUTION)
    })

    it("should normalize to lowercase before lookup", async () => {
      const res = await get("Alice", TEST_ROLLUP)
      expect(res.status).toBe(200)
      expect(mockGetTagStatus).toHaveBeenCalledWith("alice")
    })
  })

  describe("given tag has .zk.money suffix", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(ACTIVE_TAG)
      mockResolveTag.mockResolvedValue(RESOLUTION)
    })

    it("should strip suffix before lookup", async () => {
      const res = await get("alice.zk.money", TEST_ROLLUP)
      expect(res.status).toBe(200)
      expect(mockGetTagStatus).toHaveBeenCalledWith("alice")
    })
  })

  describe("given tag is not found", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(undefined)
    })

    it("should respond 404 with tag not found", async () => {
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(404)
      const body = await res.json()
      expect(body.error).toContain("tag not found")
    })
  })

  describe("given tag is retired", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(RETIRED_TAG)
    })

    it("should respond 410 with tag retired and successor", async () => {
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(410)
      const body = await res.json()
      expect(body.error).toContain("tag retired")
      expect(body.successor).toBe("bob")
    })
  })

  describe("given tag is active but no address on rollup", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(ACTIVE_TAG)
      mockResolveTag.mockResolvedValue(undefined)
    })

    it("should respond 404 with no address on rollup", async () => {
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(404)
      const body = await res.json()
      expect(body.error).toContain("no address on this rollup")
    })
  })

  describe("given tag is active and has address on rollup", () => {
    beforeEach(() => {
      mockGetTagStatus.mockResolvedValue(ACTIVE_TAG)
      mockResolveTag.mockResolvedValue(RESOLUTION)
    })

    it("should respond 200 with l2Address, rollupId, and xmtp identifiers", async () => {
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.l2Address).toBe(TEST_L2)
      expect(body.rollupId).toBe(TEST_ROLLUP)
      expect(body.xmtpAddress).toBe(TEST_XMTP)
      expect(body.xmtpInboxId).toBe(TEST_INBOX)
    })

    it("returns null xmtp fields for a pre-migration user without xmtp binding", async () => {
      mockResolveTag.mockResolvedValueOnce({
        l2Address: TEST_L2,
        rollupId: TEST_ROLLUP,
        taggingPublicKey: TEST_TPK,
      })
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.xmtpAddress).toBeNull()
      expect(body.xmtpInboxId).toBeNull()
    })
  })

  describe("given an unexpected error is thrown", () => {
    beforeEach(() => {
      mockGetTagStatus.mockRejectedValue(new Error("db connection lost"))
    })

    it("should respond 500 with the error message", async () => {
      const res = await get(TEST_TAG, TEST_ROLLUP)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe("db connection lost")
    })
  })
})
