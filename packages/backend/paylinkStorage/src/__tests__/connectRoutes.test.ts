import { describe, it, expect, beforeEach, afterEach } from "vitest"
import express from "express"
import request from "supertest"
import * as crypto from "crypto"
import paylinkRouter from "../routes/paylink.js"
import PaylinkStore from "../paylinkStore.js"

const app = express()
app.use(express.json())
app.use("/paylink", paylinkRouter)

const randomHex = (bytes: number) => crypto.randomBytes(bytes).toString("hex")
const computeCommitment = (deletionKey: string, handle: string) =>
  crypto
    .createHash("sha256")
    .update(Buffer.from(deletionKey, "hex"))
    .update(Buffer.from(handle, "hex"))
    .digest("hex")

const makeConnectBody = (overrides: Record<string, unknown> = {}) => {
  const handle = randomHex(16)
  const deletionKey = randomHex(16)
  return {
    handle,
    deletionKey,
    body: {
      handle,
      encryptedData: Buffer.from("A".repeat(50)).toString("base64"),
      commitment: computeCommitment(deletionKey, handle),
      ...overrides,
    },
  }
}

describe("Handshake-connect routes", () => {
  beforeEach(() => {
    PaylinkStore.clearAll()
  })

  afterEach(() => {
    PaylinkStore.clearAll()
  })

  describe("POST /paylink/connect + GET /paylink/connect/:handle", () => {
    it("stores a connect (+commitment) and fetches the ciphertext", async () => {
      const { handle, body } = makeConnectBody()

      const storeRes = await request(app).post("/paylink/connect").send(body)
      expect(storeRes.status).toBe(200)
      expect(storeRes.body.success).toBe(true)
      expect(storeRes.body.handle).toBe(handle)
      expect(typeof storeRes.body.expiresAt).toBe("number")

      const getRes = await request(app).get(`/paylink/connect/${handle}`)
      expect(getRes.status).toBe(200)
      expect(getRes.body.encryptedData).toBe(body.encryptedData)
    })

    it("rejects a legacy extra deviceId field", async () => {
      const { body } = makeConnectBody({ deviceId: "device-aaaaaaaa" })

      const storeRes = await request(app).post("/paylink/connect").send(body)
      expect(storeRes.status).toBe(400)
      expect(storeRes.body.error).toBe("Validation failed")
    })

    it("404s for an unknown handle", async () => {
      const res = await request(app).get(`/paylink/connect/${randomHex(16)}`)
      expect(res.status).toBe(404)
      expect(res.body.error).toBe("Connect not found")
    })

    it("rejects a too-short (non-128-bit) handle", async () => {
      const res = await request(app).get(`/paylink/connect/${randomHex(8)}`) // 64 bits
      expect(res.status).toBe(400)
      expect(res.body.error).toBe("Validation failed")
    })

    it("rejects a malformed (non-hex) commitment", async () => {
      const { body } = makeConnectBody({ commitment: "z".repeat(64) })
      const res = await request(app).post("/paylink/connect").send(body)
      expect(res.status).toBe(400)
      expect(res.body.error).toBe("Validation failed")
    })

    it("rejects oversized ciphertext", async () => {
      // Express's body parser (100kb default) rejects this before the
      // validation middleware runs — same path the legacy /store route takes.
      const { body } = makeConnectBody({ encryptedData: "A".repeat(1000001) })
      const res = await request(app).post("/paylink/connect").send(body)
      expect(res.status).toBe(413) // Payload Too Large
    })

    it("rejects invalid-base64 ciphertext", async () => {
      const { body } = makeConnectBody({ encryptedData: "not-base64@#$" })
      const res = await request(app).post("/paylink/connect").send(body)
      expect(res.status).toBe(400)
    })
  })

  describe("DELETE /paylink/connect/:handle", () => {
    it("deletes with a valid proof; subsequent fetch 404s", async () => {
      const { handle, deletionKey, body } = makeConnectBody()
      await request(app).post("/paylink/connect").send(body)

      const delRes = await request(app).delete(`/paylink/connect/${handle}`).send({ deletionKey })
      expect(delRes.status).toBe(200)
      expect(delRes.body.success).toBe(true)
      expect(delRes.body.deleted).toBe(true)

      const getRes = await request(app).get(`/paylink/connect/${handle}`)
      expect(getRes.status).toBe(404)
    })

    it("is idempotent: re-delete returns terminal success (not an error)", async () => {
      const { handle, deletionKey, body } = makeConnectBody()
      await request(app).post("/paylink/connect").send(body)

      await request(app).delete(`/paylink/connect/${handle}`).send({ deletionKey })
      const reDel = await request(app).delete(`/paylink/connect/${handle}`).send({ deletionKey })

      expect(reDel.status).toBe(200)
      expect(reDel.body.success).toBe(true)
      expect(reDel.body.deleted).toBe(false)
    })

    it("rejects a wrong proof (403) and leaves the connect intact", async () => {
      const { handle, body } = makeConnectBody()
      await request(app).post("/paylink/connect").send(body)

      const wrongKey = randomHex(16)
      const delRes = await request(app).delete(`/paylink/connect/${handle}`).send({ deletionKey: wrongKey })
      expect(delRes.status).toBe(403)

      const getRes = await request(app).get(`/paylink/connect/${handle}`)
      expect(getRes.status).toBe(200)
      expect(getRes.body.encryptedData).toBe(body.encryptedData)
    })

    it("rejects an absent proof (400 validation)", async () => {
      const { handle, body } = makeConnectBody()
      await request(app).post("/paylink/connect").send(body)

      const delRes = await request(app).delete(`/paylink/connect/${handle}`).send({})
      expect(delRes.status).toBe(400)

      const getRes = await request(app).get(`/paylink/connect/${handle}`)
      expect(getRes.status).toBe(200)
    })

    it("rejects a replayed proof against a NEW connect under the same handle", async () => {
      const first = makeConnectBody()
      await request(app).post("/paylink/connect").send(first.body)
      await request(app)
        .delete(`/paylink/connect/${first.handle}`)
        .send({ deletionKey: first.deletionKey })

      // New connect under the SAME handle, new key.
      const newDeletionKey = randomHex(16)
      const reuploaded = {
        handle: first.handle,
        encryptedData: Buffer.from("B".repeat(50)).toString("base64"),
        commitment: computeCommitment(newDeletionKey, first.handle),
      }
      await request(app).post("/paylink/connect").send(reuploaded)

      // Replaying the captured (old) proof must be rejected.
      const replay = await request(app)
        .delete(`/paylink/connect/${first.handle}`)
        .send({ deletionKey: first.deletionKey })
      expect(replay.status).toBe(403)

      // The new connect survives.
      const getRes = await request(app).get(`/paylink/connect/${first.handle}`)
      expect(getRes.body.encryptedData).toBe(reuploaded.encryptedData)
    })
  })

  it("does not collide with the legacy GET /paylink/:hash route", async () => {
    // A legacy 28-hex paylink and a connect fetch must hit different handlers.
    const legacyHash = "a1b2c3d4e5f6789012345678abcd"
    const legacyData = Buffer.from("legacy".repeat(10)).toString("base64")
    await request(app).post("/paylink/store").send({ hash: legacyHash, encryptedData: legacyData })

    const { handle, body } = makeConnectBody()
    await request(app).post("/paylink/connect").send(body)

    const legacyGet = await request(app).get(`/paylink/${legacyHash}`)
    expect(legacyGet.body.encryptedData).toBe(legacyData)

    const connectGet = await request(app).get(`/paylink/connect/${handle}`)
    expect(connectGet.body.encryptedData).toBe(body.encryptedData)
  })
})
