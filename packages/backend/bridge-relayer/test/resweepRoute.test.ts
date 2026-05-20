/**
 * Unit tests for the POST /resweep route + schema.
 *
 * Asserts:
 *   - Schema accepts a valid body, rejects bad addresses / hashes.
 *   - Route enqueues a job and returns 200 with a fresh jobId.
 *   - GET /sweep/:jobId can read back the resweep job (shared store).
 */

import { describe, it, expect } from "vitest"
import express from "express"
import request from "supertest"

import { resweepRequestSchema } from "../src/validation/schemas.js"
import { createResweepRouter } from "../src/routes/resweep.js"
import { createSweepRouter } from "../src/routes/sweep.js"
import { JobQueue } from "../src/JobQueue.js"
import type { IRelayerStore } from "../src/db/IRelayerStore.js"
import type { BridgeService } from "../src/BridgeService.js"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_ADDRESS = "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12"
const VALID_BYTES32 = "0x" + "11".repeat(32)
const VALID_AZTEC_RECIPIENT = "0x" + "1a".repeat(32)
const VALID_HEX = "0xdeadbeefcafebabe"

const validResweep = {
  depositAddress: VALID_ADDRESS,
  recipientHash: VALID_BYTES32,
  recipient: VALID_AZTEC_RECIPIENT,
  blindingSalt: VALID_HEX,
}

// ── In-memory store stub ─────────────────────────────────────────────────────

function buildStubStore(): IRelayerStore {
  const jobs = new Map<string, any>()
  return {
    async addJob(job) {
      jobs.set(job.id, { ...job })
    },
    async updateJob(id, patch) {
      const existing = jobs.get(id)
      if (existing) jobs.set(id, { ...existing, ...patch })
    },
    async getJob(id) {
      return jobs.get(id) ?? null
    },
    async listJobs() {
      return [...jobs.values()]
    },
    async addRegistration() {},
    async getRegistration() {
      return null
    },
    async listRegistrations() {
      return []
    },
    async deleteRegistration() {},
    async getJobByWithdrawL2TxHash() {
      return null
    },
  } as unknown as IRelayerStore
}

// Stub BridgeService: the route only enqueues; the worker never actually runs
// because the JobQueue never calls fn() until a worker slot is taken. Using
// a queue with concurrency=0 keeps the worker from invoking BridgeService.
function buildApp() {
  const store = buildStubStore()
  const sweepQueue = new JobQueue(0, store) // never picks up
  const bridgeService = {} as unknown as BridgeService

  const app = express()
  app.use(express.json())
  app.use("/sweep", createSweepRouter({ store, bridgeService, sweepQueue }))
  app.use("/resweep", createResweepRouter({ store, bridgeService, sweepQueue }))
  return { app, store }
}

// ── Schema ───────────────────────────────────────────────────────────────────

describe("resweepRequestSchema", () => {
  it("accepts a valid body", () => {
    const result = resweepRequestSchema.safeParse(validResweep)
    expect(result.success).toBe(true)
  })

  it("rejects a malformed depositAddress", () => {
    const bad = { ...validResweep, depositAddress: "not-an-address" }
    const result = resweepRequestSchema.safeParse(bad)
    expect(result.success).toBe(false)
  })

  it("rejects a too-short recipientHash", () => {
    const bad = { ...validResweep, recipientHash: "0x1234" }
    const result = resweepRequestSchema.safeParse(bad)
    expect(result.success).toBe(false)
  })

  it("rejects a non-Aztec recipient", () => {
    const bad = { ...validResweep, recipient: "0xabcd" }
    const result = resweepRequestSchema.safeParse(bad)
    expect(result.success).toBe(false)
  })

  it("rejects a non-hex blindingSalt", () => {
    const bad = { ...validResweep, blindingSalt: "not-hex" }
    const result = resweepRequestSchema.safeParse(bad)
    expect(result.success).toBe(false)
  })

  it("strips unknown fields", () => {
    const result = resweepRequestSchema.safeParse({ ...validResweep, extra: "drop-me" })
    expect(result.success).toBe(true)
    if (result.success) {
      expect("extra" in result.data).toBe(false)
    }
  })
})

// ── Route ────────────────────────────────────────────────────────────────────

describe("POST /resweep", () => {
  it("enqueues a resweep job and returns a fresh jobId", async () => {
    const { app, store } = buildApp()

    const res = await request(app).post("/resweep").send(validResweep).expect(200)
    expect(typeof res.body.jobId).toBe("string")
    expect(res.body.jobId.length).toBeGreaterThan(0)
    expect(res.body.status).toBe("pending")

    const stored = await store.getJob(res.body.jobId)
    expect(stored).toBeTruthy()
    expect(stored!.type).toBe("resweep")
    expect(stored!.status).toBe("pending")
    expect((stored!.params as any).depositAddress).toBe(VALID_ADDRESS)
    expect((stored!.params as any).recipient).toBe(VALID_AZTEC_RECIPIENT)
  })

  it("400s on a malformed body", async () => {
    const { app } = buildApp()
    await request(app)
      .post("/resweep")
      .send({ ...validResweep, depositAddress: "bad" })
      .expect(400)
  })

  it("makes the resweep job visible via GET /sweep/:jobId (shared store)", async () => {
    const { app } = buildApp()

    const post = await request(app).post("/resweep").send(validResweep).expect(200)
    const jobId = post.body.jobId as string

    const get = await request(app).get(`/sweep/${jobId}`).expect(200)
    expect(get.body.jobId).toBe(jobId)
    expect(get.body.status).toBe("pending")
  })
})
