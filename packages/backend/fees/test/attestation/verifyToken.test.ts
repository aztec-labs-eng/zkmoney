import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { randomBytes } from "node:crypto"
import express from "express"
import request from "supertest"
import { createAndroidAttestationRouter } from "../../src/routes/verifyAndroidAttestation.js"
import { clearRevocationCache } from "../../src/attestation/certificateRevocation.js"
import { buildToken, makeKeys, computeNonce } from "./fixtures/buildToken.js"
import { certificateChain } from "./fixtures/certificates.js"

const PACKAGE_NAME = "xyz.obsidion.mobile"
const FULL_CHAIN = [
  certificateChain.cert0,
  certificateChain.cert1,
  certificateChain.cert2,
  certificateChain.cert3,
  certificateChain.cert4,
]

const app = express()
app.use(express.json())
app.use("/attestation/android", createAndroidAttestationRouter())

const keys = makeKeys()
const fetchMock = vi.fn()
const ENV_KEYS = [
  "PLAY_INTEGRITY_ENCRYPTION_KEY",
  "PLAY_INTEGRITY_SIGNING_KEY",
  "PLAY_INTEGRITY_ALLOW_DEV",
  "ANDROID_PACKAGE_NAME",
  "SKIP_REVOCATION_CHECK",
] as const
const savedEnv: Record<string, string | undefined> = {}

interface BodyOverrides {
  payload?: object
  clientDataHash?: Buffer
  signature?: Buffer
  chain?: string[]
  signingSecretKey?: Uint8Array
}

function makeBody(overrides: BodyOverrides = {}) {
  const clientDataHash = overrides.clientDataHash ?? randomBytes(32)
  const signature = overrides.signature ?? randomBytes(64)
  const payload = overrides.payload ?? {
    requestDetails: {
      requestPackageName: PACKAGE_NAME,
      nonce: computeNonce(clientDataHash, signature),
      timestampMillis: Date.now().toString(),
    },
    appIntegrity: { appRecognitionVerdict: "PLAY_RECOGNIZED", packageName: PACKAGE_NAME },
    deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_DEVICE_INTEGRITY"] },
  }
  return {
    token: buildToken(payload, keys.kek, overrides.signingSecretKey ?? keys.secretKey),
    certificateChain: overrides.chain ?? FULL_CHAIN,
    clientDataHash: clientDataHash.toString("base64"),
    signature: signature.toString("base64"),
  }
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.PLAY_INTEGRITY_ENCRYPTION_KEY = keys.kek.toString("base64")
  process.env.PLAY_INTEGRITY_SIGNING_KEY = Buffer.from(keys.uncompressedPublicKey).toString(
    "base64",
  )
  delete process.env.PLAY_INTEGRITY_ALLOW_DEV
  delete process.env.ANDROID_PACKAGE_NAME
  delete process.env.SKIP_REVOCATION_CHECK
  clearRevocationCache()
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ entries: {} }) })
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  vi.unstubAllGlobals()
})

const post = (body: object) => request(app).post("/attestation/android/verify-token").send(body)

describe("POST /attestation/android/verify-token", () => {
  it("accepts a valid token + chain (production)", async () => {
    const res = await post(makeBody())
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      ok: true,
      verdict: {
        appRecognition: "PLAY_RECOGNIZED",
        deviceRecognition: ["MEETS_DEVICE_INTEGRITY"],
        packageName: PACKAGE_NAME,
        environment: "production",
      },
    })
  })

  it("rejects missing fields", async () => {
    expect((await post({})).status).toBe(400)
    expect((await post({ ...makeBody(), token: undefined })).status).toBe(400)
    expect((await post({ ...makeBody(), certificateChain: [certificateChain.cert0] })).status).toBe(
      400,
    )
    expect(
      (await post({ ...makeBody(), clientDataHash: randomBytes(16).toString("base64") })).status,
    ).toBe(400)
    expect(
      (await post({ ...makeBody(), signature: randomBytes(63).toString("base64") })).status,
    ).toBe(400)
  })

  it("rejects an undecryptable (tampered) token", async () => {
    const body = makeBody()
    const parts = body.token.split(".")
    const ct = Buffer.from(parts[3], "base64url")
    ct[0] ^= 0xff
    parts[3] = ct.toString("base64url")
    const res = await post({ ...body, token: parts.join(".") })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe("invalid_token")
  })

  it("rejects a token signed by an unknown key", async () => {
    const res = await post(makeBody({ signingSecretKey: makeKeys().secretKey }))
    expect(res.status).toBe(400)
    expect(res.body.error).toBe("invalid_token")
  })

  it("rejects a nonce that does not bind clientDataHash and signature", async () => {
    const body = makeBody()
    const res = await post({ ...body, signature: randomBytes(64).toString("base64") })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("nonce_mismatch")
  })

  it("rejects failing device verdicts", async () => {
    const clientDataHash = randomBytes(32)
    const signature = randomBytes(64)
    const res = await post(
      makeBody({
        clientDataHash,
        signature,
        payload: {
          requestDetails: {
            requestPackageName: PACKAGE_NAME,
            nonce: computeNonce(clientDataHash, signature),
          },
          appIntegrity: { appRecognitionVerdict: "PLAY_RECOGNIZED" },
          deviceIntegrity: { deviceRecognitionVerdict: [] },
        },
      }),
    )
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("verdict_rejected")
  })

  it("rejects a package name mismatch", async () => {
    process.env.ANDROID_PACKAGE_NAME = "xyz.obsidion.other"
    const res = await post(makeBody())
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("verdict_rejected")
    expect(res.body.detail).toContain("requestPackageName")
  })

  it("PLAY_INTEGRITY_ALLOW_DEV relaxes verdicts to development", async () => {
    process.env.PLAY_INTEGRITY_ALLOW_DEV = "true"
    const clientDataHash = randomBytes(32)
    const signature = randomBytes(64)
    const res = await post(
      makeBody({
        clientDataHash,
        signature,
        payload: {
          requestDetails: {
            requestPackageName: PACKAGE_NAME,
            nonce: computeNonce(clientDataHash, signature),
          },
          appIntegrity: { appRecognitionVerdict: "UNEVALUATED" },
          deviceIntegrity: { deviceRecognitionVerdict: [] },
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(res.body.verdict.environment).toBe("development")
  })

  it("PLAY_INTEGRITY_ALLOW_DEV never relaxes the crypto", async () => {
    process.env.PLAY_INTEGRITY_ALLOW_DEV = "true"
    const res = await post(makeBody({ signingSecretKey: makeKeys().secretKey }))
    expect(res.status).toBe(400)
    expect(res.body.error).toBe("invalid_token")
  })

  it("rejects a leaf without the Key Attestation extension", async () => {
    const res = await post(
      makeBody({
        chain: [
          certificateChain.cert1,
          certificateChain.cert2,
          certificateChain.cert3,
          certificateChain.cert4,
        ],
      }),
    )
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("leaf_certificate_invalid")
  })

  it("rejects a chain not ending at a pinned Google root", async () => {
    const res = await post(makeBody({ chain: [certificateChain.cert0, certificateChain.cert1] }))
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("untrusted_root")
  })

  it("rejects a chain with a broken link", async () => {
    const res = await post(
      makeBody({
        chain: [
          certificateChain.cert0,
          certificateChain.cert2,
          certificateChain.cert3,
          certificateChain.cert4,
        ],
      }),
    )
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("certificate_chain_invalid")
  })

  it("rejects a chain containing a revoked certificate", async () => {
    // cert0's serial is 1 -> hex "01"
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ entries: { "01": { status: "REVOKED", reason: "KEY_COMPROMISE" } } }),
    })
    const res = await post(makeBody())
    expect(res.status).toBe(403)
    expect(res.body.error).toBe("certificate_revoked")
    expect(res.body.detail).toContain("KEY_COMPROMISE")
  })

  it("SKIP_REVOCATION_CHECK bypasses the revocation lookup", async () => {
    process.env.SKIP_REVOCATION_CHECK = "true"
    fetchMock.mockRejectedValue(new Error("must not be called"))
    const res = await post(makeBody())
    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns 500 when the Play Integrity keys are not configured", async () => {
    delete process.env.PLAY_INTEGRITY_ENCRYPTION_KEY
    const res = await post(makeBody())
    expect(res.status).toBe(500)
    expect(res.body.error).toBe("server_misconfigured")
  })
})
