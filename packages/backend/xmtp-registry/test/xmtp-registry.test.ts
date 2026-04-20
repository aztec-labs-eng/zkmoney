/**
 * Integration tests for xmtp-registry.
 *
 * Full HTTP flow with App Attest in test mode (verifier.isEnabled() === false).
 *   1. Register a tag → xmtp mapping (POST /register)
 *   2. Resolve the mapping (GET /resolve/:tagHash)
 *   3. Conflict handling — tag owned by another device, attest key already bound
 *   4. Idempotent re-registration from the same device
 *   5. Validation rejects malformed bodies and params
 *
 * Requires Docker Postgres from test/globalSetup.ts (port 5440).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { createHash } from "node:crypto"
import request from "supertest"
import { createApp } from "../app.js"
import {
  setupTestDatabase,
  truncateAll,
  teardownTestDatabase,
  isDatabaseAvailable,
} from "./setup.js"
import type { Express } from "express"

// ── Helpers ───────────────────────────────────────────────────────────────────

const TAG_DOMAIN = "OBSIDION_XMTP_REGISTRY_V1:"

/** Mirror of the client-side tag-hash computation. */
function computeTagHash(normalizedTag: string): string {
  return createHash("sha256").update(TAG_DOMAIN + normalizedTag).digest("hex")
}

/**
 * In test mode the server's AppAttestVerifier short-circuits, so the
 * attestation / keyId values can be arbitrary non-empty strings. Keep them
 * realistic enough that Zod validation doesn't reject them.
 */
function makeAttestation(keyId: string) {
  return {
    attestation: Buffer.from(`test-attestation:${keyId}`).toString("base64"),
    keyId,
  }
}

const ALICE_TAG = "alice"
const BOB_TAG = "bob"
const CAROL_TAG = "carol"

const ALICE_HASH = computeTagHash(ALICE_TAG)
const BOB_HASH = computeTagHash(BOB_TAG)
const CAROL_HASH = computeTagHash(CAROL_TAG)

const ALICE_XMTP_ADDRESS = "0x" + "aa".repeat(20)
const BOB_XMTP_ADDRESS = "0x" + "bb".repeat(20)
const CAROL_XMTP_ADDRESS = "0x" + "cc".repeat(20)

// ── Setup ─────────────────────────────────────────────────────────────────────

let app: Express

const dbAvailable = await isDatabaseAvailable()

beforeAll(async () => {
  if (!dbAvailable) return
  await setupTestDatabase()
  const created = createApp({
    appAttestEnabled: false, // test mode
    rateLimit: false,
    network: "test",
  })
  app = created.app
})

beforeEach(async () => {
  if (!dbAvailable) return
  await truncateAll()
})

afterAll(async () => {
  if (!dbAvailable) return
  await teardownTestDatabase()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe.skipIf(!dbAvailable)("POST /register", () => {
  it("registers a fresh tag → xmtp mapping (201)", async () => {
    const res = await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        xmtpInboxId: "deadbeef".repeat(4),
        ...makeAttestation("alice-attest-key"),
      })

    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      ok: true,
      status: "registered",
      xmtpAddress: ALICE_XMTP_ADDRESS,
    })
    expect(typeof res.body.id).toBe("number")
  })

  it("updates an existing tag when the same attest key re-registers (200 updated)", async () => {
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("alice-attest-key"),
      })
      .expect(201)

    const ROTATED = "0x" + "a1".repeat(20)
    const res = await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ROTATED,
        xmtpInboxId: "cafef00d".repeat(4),
        ...makeAttestation("alice-attest-key"),
      })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      ok: true,
      status: "updated",
      xmtpAddress: ROTATED,
    })
  })

  it("rejects registering a tag that belongs to another device (409 conflict-tag)", async () => {
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("alice-attest-key"),
      })
      .expect(201)

    const res = await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: BOB_XMTP_ADDRESS,
        ...makeAttestation("attacker-attest-key"),
      })

    expect(res.status).toBe(409)
    expect(res.body.code).toBe("TAG_OWNED_ELSEWHERE")
  })

  it("rejects binding the same attest key to a second tag (409 conflict-attest-key)", async () => {
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("shared-attest-key"),
      })
      .expect(201)

    const res = await request(app)
      .post("/register")
      .send({
        tagHash: BOB_HASH,
        xmtpAddress: BOB_XMTP_ADDRESS,
        ...makeAttestation("shared-attest-key"),
      })

    expect(res.status).toBe(409)
    expect(res.body.code).toBe("ATTEST_KEY_ALREADY_BOUND")
  })

  it("accepts registrations without xmtpInboxId", async () => {
    const res = await request(app)
      .post("/register")
      .send({
        tagHash: CAROL_HASH,
        xmtpAddress: CAROL_XMTP_ADDRESS,
        ...makeAttestation("carol-attest-key"),
      })
    expect(res.status).toBe(201)
    expect(res.body.xmtpInboxId).toBeNull()
  })

  it("validates the request body and returns 400 on bad fields", async () => {
    const bodies = [
      {
        // tagHash wrong length
        tagHash: "deadbeef",
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("k"),
      },
      {
        // xmtpAddress malformed
        tagHash: ALICE_HASH,
        xmtpAddress: "not-an-address",
        ...makeAttestation("k"),
      },
      {
        // missing attestation
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        keyId: "k",
      },
    ]

    for (const body of bodies) {
      const res = await request(app).post("/register").send(body)
      expect(res.status, `should reject: ${JSON.stringify(body)}`).toBe(400)
      expect(res.body.error).toBe("Validation failed")
    }
  })

  it("normalizes tagHash to lowercase before storage", async () => {
    const mixedCase = ALICE_HASH.toUpperCase()
    const res = await request(app)
      .post("/register")
      .send({
        tagHash: mixedCase,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("alice-attest-key"),
      })
    expect(res.status).toBe(201)

    const resolve = await request(app).get(`/resolve/${ALICE_HASH}`)
    expect(resolve.status).toBe(200)
    expect(resolve.body.xmtpAddress).toBe(ALICE_XMTP_ADDRESS)
  })
})

describe.skipIf(!dbAvailable)("GET /resolve/:tagHash", () => {
  it("returns 404 when the tag has never been registered", async () => {
    const res = await request(app).get(`/resolve/${"f".repeat(64)}`)
    expect(res.status).toBe(404)
    expect(res.body.code).toBe("NOT_FOUND")
  })

  it("returns xmtpAddress + xmtpInboxId for a registered tag", async () => {
    const inboxId = "feedface".repeat(4)
    await request(app)
      .post("/register")
      .send({
        tagHash: BOB_HASH,
        xmtpAddress: BOB_XMTP_ADDRESS,
        xmtpInboxId: inboxId,
        ...makeAttestation("bob-attest-key"),
      })
      .expect(201)

    const res = await request(app).get(`/resolve/${BOB_HASH}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      xmtpAddress: BOB_XMTP_ADDRESS,
      xmtpInboxId: inboxId,
    })
  })

  it("reflects updates from subsequent re-registration", async () => {
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("alice-attest-key"),
      })
      .expect(201)

    const rotated = "0x" + "a2".repeat(20)
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: rotated,
        ...makeAttestation("alice-attest-key"),
      })
      .expect(200)

    const res = await request(app).get(`/resolve/${ALICE_HASH}`)
    expect(res.status).toBe(200)
    expect(res.body.xmtpAddress).toBe(rotated)
  })

  it("validates the tagHash parameter format", async () => {
    const res = await request(app).get("/resolve/not-a-hash")
    expect(res.status).toBe(400)
    expect(res.body.error).toBe("Validation failed")
  })

  it("is case-insensitive on the tagHash lookup", async () => {
    await request(app)
      .post("/register")
      .send({
        tagHash: ALICE_HASH,
        xmtpAddress: ALICE_XMTP_ADDRESS,
        ...makeAttestation("alice-attest-key"),
      })
      .expect(201)

    const res = await request(app).get(`/resolve/${ALICE_HASH.toUpperCase()}`)
    expect(res.status).toBe(200)
    expect(res.body.xmtpAddress).toBe(ALICE_XMTP_ADDRESS)
  })
})

describe.skipIf(!dbAvailable)("GET /health", () => {
  it("reports service status + network", async () => {
    const res = await request(app).get("/health")
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      status: "ok",
      service: "xmtp-registry",
      network: "test",
    })
  })
})
