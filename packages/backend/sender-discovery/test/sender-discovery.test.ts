/**
 * Sender Discovery Integration Tests
 *
 * Full HTTP flow with App Attest disabled (test mode):
 *   1. Register a device key (POST /register, skips App Attest, enrolls Ed25519 key)
 *   2. Announce a transfer (POST /transfer, Ed25519 signed)
 *   3. Poll for transfers (GET /transfers/:recipientHash, cursor-based)
 *   4. Verify auth enforcement (wrong key, revoked key, wrong sender)
 *   5. Verify idempotency and cursor semantics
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

function signTransfer(
  privateKey: Uint8Array,
  senderAddress: string,
  recipientHash: string,
): string {
  const message = `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:${senderAddress}:${recipientHash}`
  const messageBytes = new TextEncoder().encode(message)
  const signature = ed25519.sign(messageBytes, privateKey)
  return Buffer.from(signature).toString("base64")
}

function computeRecipientHash(address: string): string {
  return createHash("sha256").update(address.toLowerCase()).digest("hex")
}

// ── Test constants ─────────────────────────────────────────────────────────────

const ALICE_ADDR = "0x" + "aa".repeat(32)
const BOB_ADDR = "0x" + "bb".repeat(32)
const CAROL_ADDR = "0x" + "cc".repeat(32)

const BOB_HASH = computeRecipientHash(BOB_ADDR)
const CAROL_HASH = computeRecipientHash(CAROL_ADDR)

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
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "test-key-id-1",
      devicePublicKey: keys.publicKeyBase64,
    })

    expect(res.status).toBe(201)
    expect(res.body.ok).toBe(true)
    expect(res.body.deviceKeyId).toBeTypeOf("number")
    expect(res.body.deviceKeyId).toBeGreaterThan(0)
  })

  it.skipIf(!dbAvailable)("lowercases senderAddress", async () => {
    const keys = generateKeypair()
    const upperAddr = "0x" + "AA".repeat(32)

    const res = await request(app).post("/register").send({
      senderAddress: upperAddr,
      attestation: "dGVzdA==",
      keyId: "test-key-id-upper",
      devicePublicKey: keys.publicKeyBase64,
    })

    expect(res.status).toBe(201)
    const deviceKey = await deviceKeyStore.getById(res.body.deviceKeyId)
    expect(deviceKey?.senderAddress).toBe(ALICE_ADDR)
  })

  it.skipIf(!dbAvailable)("rejects duplicate App Attest keyId", async () => {
    const keys1 = generateKeypair()
    const keys2 = generateKeypair()

    await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "dup-key-id",
      devicePublicKey: keys1.publicKeyBase64,
    })

    const res = await request(app).post("/register").send({
      senderAddress: BOB_ADDR,
      attestation: "dGVzdA==",
      keyId: "dup-key-id",
      devicePublicKey: keys2.publicKeyBase64,
    })

    expect(res.status).toBe(409)
    expect(res.body.error).toContain("already enrolled")
  })

  it.skipIf(!dbAvailable)("re-registers same sender+key (reinstall scenario)", async () => {
    const keys = generateKeypair()

    const res1 = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "key-v1",
      devicePublicKey: keys.publicKeyBase64,
    })
    expect(res1.status).toBe(201)
    const id1 = res1.body.deviceKeyId

    const res2 = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "key-v2",
      devicePublicKey: keys.publicKeyBase64,
    })
    expect(res2.status).toBe(201)
    expect(res2.body.deviceKeyId).toBe(id1)
  })

  it.skipIf(!dbAvailable)("supports multiple devices per sender", async () => {
    const keys1 = generateKeypair()
    const keys2 = generateKeypair()

    const res1 = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "device-1",
      devicePublicKey: keys1.publicKeyBase64,
    })

    const res2 = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "device-2",
      devicePublicKey: keys2.publicKeyBase64,
    })

    expect(res1.status).toBe(201)
    expect(res2.status).toBe(201)
    expect(res1.body.deviceKeyId).not.toBe(res2.body.deviceKeyId)
  })

  it.skipIf(!dbAvailable)("rejects invalid senderAddress format", async () => {
    const keys = generateKeypair()

    const res = await request(app).post("/register").send({
      senderAddress: "not-an-address",
      attestation: "dGVzdA==",
      keyId: "test-key",
      devicePublicKey: keys.publicKeyBase64,
    })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe("Validation failed")
  })

  it.skipIf(!dbAvailable)("rejects invalid devicePublicKey format", async () => {
    const res = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "test-key",
      devicePublicKey: "not-base64!!!",
    })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe("Validation failed")
  })
})

describe("POST /transfer", () => {
  let aliceKeys: ReturnType<typeof generateKeypair>
  let aliceDeviceKeyId: number

  beforeEach(async () => {
    if (!dbAvailable) return
    await truncateAll()

    aliceKeys = generateKeypair()
    const res = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "alice-key-" + Date.now(),
      devicePublicKey: aliceKeys.publicKeyBase64,
    })
    aliceDeviceKeyId = res.body.deviceKeyId
  })

  it.skipIf(!dbAvailable)("announces a transfer with valid Ed25519 signature", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)

    const res = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    expect(res.status).toBe(201)
    expect(res.body.ok).toBe(true)
  })

  it.skipIf(!dbAvailable)("rejects invalid signature", async () => {
    const wrongSig = signTransfer(aliceKeys.privateKey, ALICE_ADDR, CAROL_HASH)

    const res = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature: wrongSig,
    })

    expect(res.status).toBe(401)
    expect(res.body.error).toBe("Invalid signature")
  })

  it.skipIf(!dbAvailable)("rejects wrong sender for device key", async () => {
    const signature = signTransfer(aliceKeys.privateKey, BOB_ADDR, BOB_HASH)

    const res = await request(app).post("/transfer").send({
      senderAddress: BOB_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    expect(res.status).toBe(403)
    expect(res.body.error).toContain("does not belong")
  })

  it.skipIf(!dbAvailable)("rejects unknown deviceKeyId", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)

    const res = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: 99999,
      signature,
    })

    expect(res.status).toBe(403)
    expect(res.body.error).toContain("not found")
  })

  it.skipIf(!dbAvailable)("rejects revoked device key", async () => {
    await deviceKeyStore.revoke(aliceDeviceKeyId)

    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)

    const res = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    expect(res.status).toBe(403)
    expect(res.body.error).toContain("revoked")
  })

  it.skipIf(!dbAvailable)("duplicate announcement is idempotent — only one row created", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)

    const res1 = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })
    expect(res1.status).toBe(201)

    const res2 = await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })
    expect(res2.status).toBe(201)

    const poll = await request(app).get(`/transfers/${BOB_HASH}`)
    expect(poll.body.transfers).toHaveLength(1)
  })

  it.skipIf(!dbAvailable)("different senders to same recipient creates separate entries", async () => {
    const bobKeys = generateKeypair()
    const bobReg = await request(app).post("/register").send({
      senderAddress: BOB_ADDR,
      attestation: "dGVzdA==",
      keyId: "bob-key-" + Date.now(),
      devicePublicKey: bobKeys.publicKeyBase64,
    })

    const aliceSig = signTransfer(aliceKeys.privateKey, ALICE_ADDR, CAROL_HASH)
    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: CAROL_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature: aliceSig,
    })

    const bobSig = signTransfer(bobKeys.privateKey, BOB_ADDR, CAROL_HASH)
    await request(app).post("/transfer").send({
      senderAddress: BOB_ADDR,
      recipientHash: CAROL_HASH,
      deviceKeyId: bobReg.body.deviceKeyId,
      signature: bobSig,
    })

    const poll = await request(app).get(`/transfers/${CAROL_HASH}`)
    expect(poll.body.transfers).toHaveLength(2)

    const senders = poll.body.transfers.map((t: any) => t.senderAddress)
    expect(senders).toContain(ALICE_ADDR)
    expect(senders).toContain(BOB_ADDR)
  })
})

describe("GET /transfers/:recipientHash", () => {
  let aliceKeys: ReturnType<typeof generateKeypair>
  let aliceDeviceKeyId: number

  beforeEach(async () => {
    if (!dbAvailable) return
    await truncateAll()

    aliceKeys = generateKeypair()
    const res = await request(app).post("/register").send({
      senderAddress: ALICE_ADDR,
      attestation: "dGVzdA==",
      keyId: "alice-poll-key-" + Date.now(),
      devicePublicKey: aliceKeys.publicKeyBase64,
    })
    aliceDeviceKeyId = res.body.deviceKeyId
  })

  it.skipIf(!dbAvailable)("returns empty array for unknown recipientHash", async () => {
    const unknownHash = "ff".repeat(32)
    const res = await request(app).get(`/transfers/${unknownHash}`)

    expect(res.status).toBe(200)
    expect(res.body.transfers).toEqual([])
    expect(res.body.nextCursor).toBeNull()
  })

  it.skipIf(!dbAvailable)("returns transfers with correct shape", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)
    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    const res = await request(app).get(`/transfers/${BOB_HASH}`)

    expect(res.status).toBe(200)
    expect(res.body.transfers).toHaveLength(1)

    const transfer = res.body.transfers[0]
    expect(transfer.id).toBeTypeOf("number")
    expect(transfer.senderAddress).toBe(ALICE_ADDR)
    expect(transfer.createdAt).toBeTypeOf("number")
    expect(res.body.nextCursor).toBe(transfer.id)
  })

  it.skipIf(!dbAvailable)("cursor-based pagination works", async () => {
    const senders = [ALICE_ADDR, BOB_ADDR, CAROL_ADDR]
    for (const sender of senders) {
      const keys = generateKeypair()
      const reg = await request(app).post("/register").send({
        senderAddress: sender,
        attestation: "dGVzdA==",
        keyId: `key-${sender}-${Date.now()}`,
        devicePublicKey: keys.publicKeyBase64,
      })
      const sig = signTransfer(keys.privateKey, sender, BOB_HASH)
      await request(app).post("/transfer").send({
        senderAddress: sender,
        recipientHash: BOB_HASH,
        deviceKeyId: reg.body.deviceKeyId,
        signature: sig,
      })
    }

    const poll1 = await request(app).get(`/transfers/${BOB_HASH}`)
    expect(poll1.body.transfers).toHaveLength(3)
    const cursor = poll1.body.nextCursor

    const poll2 = await request(app).get(`/transfers/${BOB_HASH}?cursor=${cursor}`)
    expect(poll2.body.transfers).toHaveLength(0)
    expect(poll2.body.nextCursor).toBe(cursor)
  })

  it.skipIf(!dbAvailable)("cursor returns only newer entries", async () => {
    const aliceSig = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)
    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature: aliceSig,
    })

    const poll1 = await request(app).get(`/transfers/${BOB_HASH}`)
    const cursor = poll1.body.nextCursor

    const carolKeys = generateKeypair()
    const carolReg = await request(app).post("/register").send({
      senderAddress: CAROL_ADDR,
      attestation: "dGVzdA==",
      keyId: "carol-key-" + Date.now(),
      devicePublicKey: carolKeys.publicKeyBase64,
    })
    const carolSig = signTransfer(carolKeys.privateKey, CAROL_ADDR, BOB_HASH)
    await request(app).post("/transfer").send({
      senderAddress: CAROL_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: carolReg.body.deviceKeyId,
      signature: carolSig,
    })

    const poll2 = await request(app).get(`/transfers/${BOB_HASH}?cursor=${cursor}`)
    expect(poll2.body.transfers).toHaveLength(1)
    expect(poll2.body.transfers[0].senderAddress).toBe(CAROL_ADDR)
  })

  it.skipIf(!dbAvailable)("recipientHash is case-insensitive", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)
    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    const upperHash = BOB_HASH.toUpperCase()
    const res = await request(app).get(`/transfers/${upperHash}`)
    expect(res.body.transfers).toHaveLength(1)
  })

  it.skipIf(!dbAvailable)("rejects invalid recipientHash format", async () => {
    const res = await request(app).get("/transfers/not-a-hash")
    expect(res.status).toBe(400)
  })

  it.skipIf(!dbAvailable)("rejects invalid cursor", async () => {
    const res = await request(app).get(`/transfers/${BOB_HASH}?cursor=abc`)
    expect(res.status).toBe(400)
  })

  it.skipIf(!dbAvailable)("replay does not refresh created_at — invisible to cursor", async () => {
    const signature = signTransfer(aliceKeys.privateKey, ALICE_ADDR, BOB_HASH)

    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    const poll1 = await request(app).get(`/transfers/${BOB_HASH}`)
    const cursor = poll1.body.nextCursor

    // Replay the same announcement
    await request(app).post("/transfer").send({
      senderAddress: ALICE_ADDR,
      recipientHash: BOB_HASH,
      deviceKeyId: aliceDeviceKeyId,
      signature,
    })

    // Should still be empty — ON CONFLICT DO NOTHING, id unchanged
    const poll2 = await request(app).get(`/transfers/${BOB_HASH}?cursor=${cursor}`)
    expect(poll2.body.transfers).toHaveLength(0)
  })
})
