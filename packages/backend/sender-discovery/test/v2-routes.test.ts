/**
 * v2 route integration tests.
 *
 * Runs against a real Postgres (`pnpm db:up`) with `appAttestEnabled: false`
 * so the App Attest crypto-verification is stubbed. That lets us exercise
 * every other concern end-to-end: Zod validation, header parsing, version
 * floor, idempotent register fast-path, transaction semantics, rate
 * limits, counter handling, poll response shape, revoke idempotency.
 *
 * Covers the four /v2/* endpoints plus cross-endpoint flows.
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

// ── Fixtures ────────────────────────────────────────────────────────────────

// Canonical-format appAttestKeyId: SHA-256 of a public key, base64 with
// padding → 44 chars. Content is arbitrary for stubbed mode.
function makeAppAttestKeyId(seed: string): string {
  return createHash("sha256").update(seed).digest().toString("base64")
}

// Any base64 blob will pass Zod; stubbed server doesn't care about content.
const DUMMY_ATTESTATION = Buffer.from(
  "synthetic-attestation-bytes-for-test".repeat(10),
).toString("base64")

const DUMMY_ASSERTION = Buffer.from("synthetic-assertion-bytes").toString("base64")
const DUMMY_ENCRYPTED_SENDER = Buffer.from(
  "synthetic-encrypted-sender-blob",
).toString("base64")

const DOMAIN_SEPARATOR = "OBSIDION_SENDER_DISCOVERY:"
function recipientHashOf(address: string): string {
  return createHash("sha256")
    .update(DOMAIN_SEPARATOR + address.toLowerCase())
    .digest("hex")
}

const ALICE = recipientHashOf("0x" + "aa".repeat(32))
const BOB = recipientHashOf("0x" + "bb".repeat(32))

const APP_VERSION = "2.14.3"
const MIN_APP_VERSION = "1.0.0" // lenient floor so most tests pass the gate

// ── Setup ───────────────────────────────────────────────────────────────────

let app: Express

const dbAvailable = await isDatabaseAvailable()

if (!dbAvailable) {
  console.warn("Skipping v2 route tests — Postgres not available on port 5434.")
}

beforeAll(async () => {
  if (!dbAvailable) return
  await setupTestDatabase()
  const created = createApp({
    appAttestEnabled: false, // crypto stubbed; routes otherwise real
    rateLimit: false, // per-IP limit off so we can focus on per-key behavior
    network: "sandbox",
    minAppVersion: MIN_APP_VERSION,
  })
  app = created.app
})

afterAll(async () => {
  if (!dbAvailable) return
  await teardownTestDatabase()
})

beforeEach(async () => {
  if (!dbAvailable) return
  await truncateAll()
})

// ── /v2/register ────────────────────────────────────────────────────────────

describe.skipIf(!dbAvailable)("/v2/register", () => {
  const keyId = makeAppAttestKeyId("register-base")

  it("rejects requests without X-App-Version header", async () => {
    const res = await request(app)
      .post("/v2/register")
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: "version_header_missing" })
  })

  it("rejects requests with malformed X-App-Version header", async () => {
    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", "v1.2.3")
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: "version_header_missing" })
  })

  it("rejects appAttestKeyId that isn't 44 base64 chars", async () => {
    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: "A".repeat(40), attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(400)
    expect(res.body).toHaveProperty("error", "Validation failed")
  })

  it("rejects missing attestation", async () => {
    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId })
    expect(res.status).toBe(400)
  })

  it("returns 201 on successful first-time enrollment", async () => {
    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(201)
    expect(res.body.ok).toBe(true)
    expect(typeof res.body.expiresAt).toBe("number")
    expect(res.body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000))
  })

  it("is idempotent on byte-for-byte retry (200 with same expiresAt)", async () => {
    const first = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(first.status).toBe(201)
    const expiresAt = first.body.expiresAt

    const second = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(second.status).toBe(200)
    expect(second.body).toEqual({ ok: true, expiresAt })
  })

  it("rejects re-register with a different attestation under the same keyId (409)", async () => {
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
      .expect(201)

    const differentBlob = Buffer.from("different-bytes").toString("base64")
    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: differentBlob })
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: "key_already_enrolled" })
  })

  it("returns 426 upgrade_required when app version below MIN_APP_VERSION", async () => {
    const strictApp = createApp({
      appAttestEnabled: false,
      rateLimit: false,
      network: "sandbox",
      minAppVersion: "99.0.0", // high floor
    })
    const res = await request(strictApp.app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(426)
    expect(res.body).toMatchObject({
      error: "upgrade_required",
      minVersion: "99.0.0",
      currentVersion: APP_VERSION,
    })
  })

  it("handles concurrent identical first-register requests without 500", async () => {
    const key = makeAppAttestKeyId("concurrent")
    const [first, second] = await Promise.all([
      request(app)
        .post("/v2/register")
        .set("X-App-Version", APP_VERSION)
        .send({ appAttestKeyId: key, attestation: DUMMY_ATTESTATION }),
      request(app)
        .post("/v2/register")
        .set("X-App-Version", APP_VERSION)
        .send({ appAttestKeyId: key, attestation: DUMMY_ATTESTATION }),
    ])
    // Exactly one should get 201, the other 200 via the ON-CONFLICT byte-match fallback.
    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([200, 201])
    expect(first.body.expiresAt).toBe(second.body.expiresAt)
  })
})

// ── /v2/transfer ────────────────────────────────────────────────────────────

describe.skipIf(!dbAvailable)("/v2/transfer", () => {
  const keyId = makeAppAttestKeyId("transfer-base")

  async function enroll(kid: string = keyId): Promise<void> {
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: kid, attestation: DUMMY_ATTESTATION })
      .expect(201)
  }

  it("rejects requests without X-App-Version header", async () => {
    const res = await request(app).post("/v2/transfer").send({
      appAttestKeyId: keyId,
      recipientHash: ALICE,
      encryptedSender: DUMMY_ENCRYPTED_SENDER,
      assertion: DUMMY_ASSERTION,
    })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: "version_header_missing" })
  })

  it("returns 403 device_not_found when the device isn't enrolled", async () => {
    const res = await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: makeAppAttestKeyId("unknown"),
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: "device_not_found" })
  })

  it("rejects uppercase recipientHash via Zod validation", async () => {
    await enroll()
    const res = await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE.toUpperCase(),
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(400)
  })

  it("returns 201 on a valid announcement", async () => {
    await enroll()
    const res = await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ ok: true })
  })

  it("advances counter_floor so immediate second call trips the 30s rate limit", async () => {
    await enroll()
    await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
      .expect(201)

    const second = await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: BOB,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(second.status).toBe(429)
    expect(second.body).toMatchObject({ error: "rate_limit_30s" })
  })

  it("returns 426 upgrade_required when below floor", async () => {
    await enroll()
    const strict = createApp({
      appAttestEnabled: false,
      rateLimit: false,
      network: "sandbox",
      minAppVersion: "99.0.0",
    })
    const res = await request(strict.app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(426)
    expect(res.body).toMatchObject({ error: "upgrade_required" })
  })
})

// ── GET /v2/transfers/:recipientHash ────────────────────────────────────────

describe.skipIf(!dbAvailable)("GET /v2/transfers/:recipientHash", () => {
  it("returns empty transfers with nextCursor=null when no rows", async () => {
    const res = await request(app).get(`/v2/transfers/${ALICE}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ transfers: [], nextCursor: null })
  })

  it("rejects uppercase recipientHash in the URL path", async () => {
    const res = await request(app).get(`/v2/transfers/${ALICE.toUpperCase()}`)
    expect(res.status).toBe(400)
  })

  it("returns announced rows without senderHash", async () => {
    const keyId = makeAppAttestKeyId("poll-base")
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
      .expect(201)
    await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
      .expect(201)

    const res = await request(app).get(`/v2/transfers/${ALICE}`)
    expect(res.status).toBe(200)
    expect(res.body.transfers).toHaveLength(1)
    const row = res.body.transfers[0]
    // Shape: id, encryptedSender, createdAt only — NO senderHash.
    expect(Object.keys(row).sort()).toEqual(["createdAt", "encryptedSender", "id"])
    expect(row.encryptedSender).toBe(DUMMY_ENCRYPTED_SENDER)
    expect(typeof row.id).toBe("number")
    expect(typeof row.createdAt).toBe("number")
    expect(res.body.nextCursor).toBe(row.id)
  })

  it("filters out transfers addressed to a different recipientHash", async () => {
    const keyId = makeAppAttestKeyId("poll-filter")
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
      .expect(201)
    await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
      .expect(201)

    const res = await request(app).get(`/v2/transfers/${BOB}`)
    expect(res.status).toBe(200)
    expect(res.body.transfers).toEqual([])
  })

  it("respects cursor pagination", async () => {
    const kidA = makeAppAttestKeyId("cursor-a")
    const kidB = makeAppAttestKeyId("cursor-b")
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: kidA, attestation: DUMMY_ATTESTATION })
      .expect(201)
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: kidB, attestation: DUMMY_ATTESTATION })
      .expect(201)

    // Two announcements to ALICE from two distinct devices (single device
    // would trip the 30s per-key limit).
    await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: kidA,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
      .expect(201)
    await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: kidB,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
      .expect(201)

    // Page 1: both rows.
    const page1 = await request(app).get(`/v2/transfers/${ALICE}`).expect(200)
    expect(page1.body.transfers).toHaveLength(2)
    const firstId = page1.body.transfers[0].id

    // Page 2: only rows with id > firstId.
    const page2 = await request(app)
      .get(`/v2/transfers/${ALICE}`)
      .query({ cursor: firstId })
    expect(page2.status).toBe(200)
    expect(page2.body.transfers).toHaveLength(1)
    expect(page2.body.transfers[0].id).toBeGreaterThan(firstId)
  })

  it("rejects negative cursor", async () => {
    const res = await request(app).get(`/v2/transfers/${ALICE}`).query({ cursor: "-1" })
    expect(res.status).toBe(400)
  })
})

// ── /v2/device/revoke ───────────────────────────────────────────────────────

describe.skipIf(!dbAvailable)("/v2/device/revoke", () => {
  const keyId = makeAppAttestKeyId("revoke-base")

  async function enroll(): Promise<void> {
    await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
      .expect(201)
  }

  it("rejects requests without X-App-Version header", async () => {
    const res = await request(app)
      .post("/v2/device/revoke")
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: "version_header_missing" })
  })

  it("returns 403 device_not_found when device never enrolled", async () => {
    const res = await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: makeAppAttestKeyId("never-enrolled"),
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: "device_not_found" })
  })

  it("returns 200 on successful revoke", async () => {
    await enroll()
    const res = await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
  })

  it("does NOT reject on already-revoked device — permissive idempotency", async () => {
    await enroll()
    await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
      .expect(200)

    // A fresh-assertion re-revoke (stub bumps counter each call) returns 200.
    const second = await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
    expect(second.status).toBe(200)
  })

  it("causes subsequent transfers to return 403 revoked", async () => {
    await enroll()
    await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
      .expect(200)

    const res = await request(app)
      .post("/v2/transfer")
      .set("X-App-Version", APP_VERSION)
      .send({
        appAttestKeyId: keyId,
        recipientHash: ALICE,
        encryptedSender: DUMMY_ENCRYPTED_SENDER,
        assertion: DUMMY_ASSERTION,
      })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: "revoked" })
  })

  it("returns 409 revoked on re-register attempt of revoked key", async () => {
    await enroll()
    await request(app)
      .post("/v2/device/revoke")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, assertion: DUMMY_ASSERTION })
      .expect(200)

    const res = await request(app)
      .post("/v2/register")
      .set("X-App-Version", APP_VERSION)
      .send({ appAttestKeyId: keyId, attestation: DUMMY_ATTESTATION })
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: "revoked" })
  })
})

// ── /health ─────────────────────────────────────────────────────────────────

describe.skipIf(!dbAvailable)("/health", () => {
  it("reports network", async () => {
    const res = await request(app).get("/health")
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      status: "ok",
      service: "sender-discovery",
      network: "sandbox",
    })
  })
})
