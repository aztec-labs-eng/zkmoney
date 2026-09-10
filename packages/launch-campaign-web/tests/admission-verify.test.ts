import { afterEach, describe, expect, it, vi } from "vitest"
import { admissionVerifyPreimage } from "../lib/admissionPreimage"
import { dbRun } from "../src/api/db"
import { createTestBackend, signInWithSiwe, testSigner, type TestBackend } from "./helpers"

const NOW = () => Math.floor(Date.now() / 1000)

async function signedBody(signer: ReturnType<typeof testSigner>, timestamp = NOW()) {
  return {
    address: signer.address,
    timestamp,
    signature: await signer.signMessage({
      message: admissionVerifyPreimage(signer.address, timestamp),
    }),
  }
}

const post = (backend: TestBackend, body: unknown) =>
  backend.handler(
    new Request(`${backend.baseURL}/api/admission/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

describe("POST /api/admission/verify", () => {
  it("answers queued with a position for a signed-up address, no session cookie involved", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)

    const res = await post(backend, await signedBody(signer))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: "queued", queuePosition: 1 })
  })

  it("answers granted once access is stamped, and accepts a differently-cased address", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)
    await dbRun(backend.db, `update "user" set "access_granted_at" = ?`, [
      new Date().toISOString(),
    ])

    const body = await signedBody(signer)
    const res = await post(backend, { ...body, address: body.address.toLowerCase() })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: "granted", queuePosition: null })
  })

  it("rejects a signature by a different key", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)

    const impostor = await signedBody(testSigner())
    const res = await post(backend, { ...impostor, address: signer.address })
    expect(res.status).toBe(401)
  })

  it("rejects a stale timestamp even with a valid signature", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)

    const res = await post(backend, await signedBody(signer, NOW() - 3600))
    expect(res.status).toBe(401)
  })

  it("accepts a timestamp 300s off and rejects one 301s off", async () => {
    const backend = await createTestBackend()
    const signer = testSigner()
    await signInWithSiwe(backend, signer)
    // Freeze the clock so a wall-clock second between signing and verifying can't turn 300 into 301.
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
    try {
      const now = NOW()
      const atLimit = await post(backend, await signedBody(signer, now - 300))
      expect(atLimit.status).toBe(200)
      const overLimit = await post(backend, await signedBody(signer, now - 301))
      expect(overLimit.status).toBe(401)
    } finally {
      vi.useRealTimers()
    }
  })

  it("404s a validly-signed address that never signed up", async () => {
    const backend = await createTestBackend()
    const res = await post(backend, await signedBody(testSigner()))
    expect(res.status).toBe(404)
  })

  it("400s a malformed payload", async () => {
    const backend = await createTestBackend()
    const res = await post(backend, { address: "0xnothex", timestamp: "soon", signature: "0x" })
    expect(res.status).toBe(400)
  })
})
