/**
 * Sender Discovery Integration Tests
 *
 * Covers the `POST /register` device-enrollment path. The
 * fund-announcement path (`POST /transfer`, `GET /transfers/:recipientHash`,
 * `transfer_events` table) was removed in Unit 9 of the XMTP migration —
 * XMTP DMs now carry tag-to-tag fund notifications.
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { createHash } from "node:crypto"
import request from "supertest"
import { ed25519 } from "@noble/curves/ed25519"
import { createApp } from "../app.js"
import {
  setupTestDatabase,
  truncateAll,
  teardownTestDatabase,
  isDatabaseAvailable,
} from "./setup.js"
import type { Express } from "express"
import type { DeviceKeyStore } from "../src/stores/DeviceKeyStore.js"

// ── Helpers ────────────────────────────────────────────────────────────────────

const DOMAIN_SEPARATOR = "OBSIDION_SENDER_DISCOVERY:"

function generateKeypair() {
  const privateKey = ed25519.utils.randomPrivateKey()
  const publicKey = ed25519.getPublicKey(privateKey)
  return {
    privateKey,
    publicKey,
    publicKeyBase64: Buffer.from(publicKey).toString("base64"),
    privateKeyBase64: Buffer.from(privateKey).toString("base64"),
  }
}

/** Domain-separated SHA256 hash of an address (matches client-side computeSenderHash) */
function computeAddressHash(address: string): string {
  return createHash("sha256")
    .update(DOMAIN_SEPARATOR + address.toLowerCase())
    .digest("hex")
}

// ── Test constants ─────────────────────────────────────────────────────────────

const ALICE_ADDR = "0x" + "aa".repeat(32)

const ALICE_HASH = computeAddressHash(ALICE_ADDR)

// ── Setup ──────────────────────────────────────────────────────────────────────

let app: Express
let deviceKeyStore: DeviceKeyStore

// Check DB availability synchronously at module load so skipIf works
const dbAvailable = await isDatabaseAvailable()

if (!dbAvailable) {
  console.warn("Skipping tests — Postgres not available on port 5434. Run: docker compose up -d")
}

beforeAll(async () => {
  if (!dbAvailable) return

  await setupTestDatabase()
  const created = createApp({ appAttestEnabled: false, rateLimit: false, network: "test" })
  app = created.app
  deviceKeyStore = created.deviceKeyStore
})

afterAll(async () => {
  if (dbAvailable) {
    await teardownTestDatabase()
  }
})

// ── Tests ──────────────────────────────────────────────────────────────────────

describe("GET /health", () => {
  it.skipIf(!dbAvailable)("returns ok", async () => {
    const res = await request(app).get("/health")
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: "ok", service: "sender-discovery", network: "test" })
  })
})

describe("POST /register", () => {
  beforeEach(async () => {
    if (!dbAvailable) return
    await truncateAll()
  })

  it.skipIf(!dbAvailable)("registers a device key and returns deviceKeyId", async () => {
    const keys = generateKeypair()

    const res = await request(app).post("/register").send({
      senderHash: ALICE_HASH,
      attestation: "dGVzdA==",
      keyId: "test-key-id-1",
      devicePublicKey: keys.publicKeyBase64,
    })

    expect(res.status).toBe(201)
    expect(res.body.ok).toBe(true)
    expect(res.body.deviceKeyId).toBeTypeOf("number")
  })

  it.skipIf(!dbAvailable)("persists the keyId so subsequent calls reuse it", async () => {
    const keys = generateKeypair()

    await request(app).post("/register").send({
      senderHash: ALICE_HASH,
      attestation: "dGVzdA==",
      keyId: "test-key-id-2",
      devicePublicKey: keys.publicKeyBase64,
    })

    expect(await deviceKeyStore.hasAttestKeyId("test-key-id-2")).toBe(true)
  })

  it.skipIf(!dbAvailable)("returns 409 when an attest keyId is already enrolled", async () => {
    const keys1 = generateKeypair()
    const keys2 = generateKeypair()

    await request(app).post("/register").send({
      senderHash: ALICE_HASH,
      attestation: "dGVzdA==",
      keyId: "duplicate-key-id",
      devicePublicKey: keys1.publicKeyBase64,
    })

    const res = await request(app).post("/register").send({
      senderHash: ALICE_HASH,
      attestation: "dGVzdA==",
      keyId: "duplicate-key-id",
      devicePublicKey: keys2.publicKeyBase64,
    })

    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/already enrolled/i)
  })

  it.skipIf(!dbAvailable)("rejects an invalid request body", async () => {
    const res = await request(app).post("/register").send({
      senderHash: "not-a-hash",
      attestation: "dGVzdA==",
      keyId: "test-key",
      devicePublicKey: "not-base64!!!",
    })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe("Validation failed")
  })
})
