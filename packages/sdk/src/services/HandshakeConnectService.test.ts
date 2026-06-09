import { describe, it, expect, beforeEach } from "vitest"
import { Buffer } from "buffer"
import {
  HandshakeConnectService,
  type HandshakeConnectPayload,
} from "./HandshakeConnectService.js"
import {
  ConnectDeleteForbiddenError,
  PaylinkStorageClient,
} from "./paylink/PaylinkStorageClient.js"

/**
 * In-memory stand-in for the backend connect store. Mirrors the server's
 * commitment + idempotent-delete contract closely enough to exercise the
 * client round-trip without HTTP. The commitment math here intentionally
 * duplicates the server (`SHA-256(deletionKey ‖ handle)` over raw bytes) so a
 * skew between the service and the server scheme would surface as a test
 * failure, not a silent runtime mismatch.
 */
class FakeStorageClient extends PaylinkStorageClient {
  connects = new Map<string, { encryptedData: string; commitment: string }>()

  constructor() {
    super("http://test.invalid")
  }

  override async storeConnect(params: {
    handle: string
    encryptedData: string
    commitment: string
    ttlMs?: number
  }): Promise<void> {
    this.connects.set(params.handle, {
      encryptedData: params.encryptedData,
      commitment: params.commitment,
    })
  }

  override async fetchConnect(handle: string): Promise<string> {
    const entry = this.connects.get(handle)
    if (!entry) {
      throw new Error("Failed to fetch connect: 404 Not Found")
    }
    return entry.encryptedData
  }

  override async deleteConnect(handle: string, deletionKey: string): Promise<void> {
    const entry = this.connects.get(handle)
    // Idempotent: already-gone is success (matches server).
    if (!entry) return
    const expected = HandshakeConnectService.computeCommitment(deletionKey, handle)
    if (expected !== entry.commitment) {
      // Matches the real client: a bad proof is a typed permanent failure.
      throw new ConnectDeleteForbiddenError("Failed to delete connect: 403 Forbidden")
    }
    this.connects.delete(handle)
  }
}

function samplePayload(overrides: Partial<HandshakeConnectPayload> = {}): HandshakeConnectPayload {
  return {
    version: "1.0:testnet",
    xmtpHandle: "0x1111111111111111111111111111111111111111",
    uuid: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    l2Address: "0x" + "1".repeat(64),
    time: 1_700_000_000_000,
    ...overrides,
  }
}

describe("HandshakeConnectService.computeCommitment", () => {
  it("matches SHA-256(deletionKey ‖ handle) over raw bytes (server scheme)", async () => {
    // Hand-computed reference: SHA-256 of the concatenated raw bytes of two
    // all-zero 16-byte values (handle = 32 zero bits, deletionKey = 32 zero
    // bits). This pins the byte-for-byte scheme the server depends on.
    const handle = "00".repeat(16)
    const deletionKey = "00".repeat(16)
    const got = HandshakeConnectService.computeCommitment(deletionKey, handle)
    // 32 zero bytes → known SHA-256 digest.
    expect(got).toBe(
      "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925",
    )
  })

  it("is order-sensitive (binds the deletion key to the handle)", () => {
    const a = HandshakeConnectService.computeCommitment("aa".repeat(16), "bb".repeat(16))
    const b = HandshakeConnectService.computeCommitment("bb".repeat(16), "aa".repeat(16))
    expect(a).not.toBe(b)
  })
})

describe("HandshakeConnectService round-trip", () => {
  let fake: FakeStorageClient
  let service: HandshakeConnectService

  beforeEach(() => {
    fake = new FakeStorageClient()
    service = new HandshakeConnectService({ storageClient: fake })
  })

  it("create → resolve round-trips the payload", async () => {
    const payload = samplePayload()
    const { handle, key } = await service.create(payload)

    expect(handle).toMatch(/^[0-9a-f]{32}$/) // >=128-bit hex handle
    expect(key.length).toBeGreaterThan(0)

    const resolved = await service.resolve(handle, key)
    expect(resolved).toEqual(payload)
  })

  it("uploads a commitment matching SHA-256(deletionKey ‖ handle)", async () => {
    const { handle, deletionKey } = await service.create(samplePayload())
    const stored = fake.connects.get(handle)
    expect(stored).toBeDefined()
    expect(stored!.commitment).toBe(
      HandshakeConnectService.computeCommitment(deletionKey, handle),
    )
  })

  it("delete with the right key removes it; resolve after fails cleanly", async () => {
    const { handle, key, deletionKey } = await service.create(samplePayload())

    // Sanity: resolvable before delete.
    await expect(service.resolve(handle, key)).resolves.toBeDefined()

    await service.delete(handle, deletionKey)

    await expect(service.resolve(handle, key)).rejects.toThrow(/fetch connect/i)
    expect(fake.connects.has(handle)).toBe(false)
  })

  it("delete is idempotent (re-delete an already-gone connect succeeds)", async () => {
    const { handle, deletionKey } = await service.create(samplePayload())
    await service.delete(handle, deletionKey)
    await expect(service.delete(handle, deletionKey)).resolves.toBeUndefined()
  })

  it("delete with a wrong deletion key is rejected; connect intact", async () => {
    const { handle, key } = await service.create(samplePayload())
    const wrongKey = "ff".repeat(16)
    await expect(service.delete(handle, wrongKey)).rejects.toThrow(/403|forbidden/i)
    // Connect still resolvable — the bad proof did not delete it.
    await expect(service.resolve(handle, key)).resolves.toBeDefined()
  })
})

describe("HandshakeConnectService integrity (AEAD fails closed)", () => {
  let fake: FakeStorageClient
  let service: HandshakeConnectService

  beforeEach(() => {
    fake = new FakeStorageClient()
    service = new HandshakeConnectService({ storageClient: fake })
  })

  it("tampered ciphertext → GCM auth fails, no partial payload", async () => {
    const { handle, key } = await service.create(samplePayload())

    // Flip one bit in the middle of the stored ciphertext region.
    const stored = fake.connects.get(handle)!
    const raw = Buffer.from(stored.encryptedData, "base64")
    const flipIndex = Math.floor(raw.length / 2)
    raw[flipIndex] ^= 0x01
    fake.connects.set(handle, { ...stored, encryptedData: raw.toString("base64") })

    await expect(service.resolve(handle, key)).rejects.toThrow(/authentication failed/i)
  })

  it("tampered nonce → GCM auth fails", async () => {
    const { handle, key } = await service.create(samplePayload())
    const stored = fake.connects.get(handle)!
    const raw = Buffer.from(stored.encryptedData, "base64")
    raw[0] ^= 0x01 // first byte is in the nonce
    fake.connects.set(handle, { ...stored, encryptedData: raw.toString("base64") })

    await expect(service.resolve(handle, key)).rejects.toThrow(/authentication failed/i)
  })

  it("tampered GCM tag → auth fails", async () => {
    const { handle, key } = await service.create(samplePayload())
    const stored = fake.connects.get(handle)!
    const raw = Buffer.from(stored.encryptedData, "base64")
    raw[raw.length - 1] ^= 0x01 // last byte is in the GCM auth tag
    fake.connects.set(handle, { ...stored, encryptedData: raw.toString("base64") })

    await expect(service.resolve(handle, key)).rejects.toThrow(/authentication failed/i)
  })

  it("wrong fragment key → decrypt fails cleanly (GCM auth mismatch)", async () => {
    const { handle } = await service.create(samplePayload())
    // A different base64url key derives a different AEAD key, so GCM's auth tag
    // check fails and no plaintext is produced — fail closed.
    const wrongKey = Buffer.alloc(16, 0x07).toString("base64").replace(/=+$/, "")
    await expect(service.resolve(handle, wrongKey)).rejects.toThrow(/authentication failed/i)
  })

  it("connect shorter than nonce+tag → rejected as too short", async () => {
    // Anything that can't even hold the 12-byte nonce + 16-byte GCM tag (28 B).
    for (const len of [0, 8, 27]) {
      await expect(
        HandshakeConnectService.decrypt(Buffer.alloc(len), Buffer.alloc(16)),
      ).rejects.toThrow(/too short/i)
    }
  })

  it("connect >= nonce+tag but not a valid seal → GCM auth fails (no partial payload)", async () => {
    // >=28 bytes is structurally large enough to attempt decryption; an
    // all-zero (or otherwise forged) seal fails GCM's auth tag, not the
    // length guard.
    for (const len of [28, 48, 63]) {
      await expect(
        HandshakeConnectService.decrypt(Buffer.alloc(len), Buffer.alloc(16)),
      ).rejects.toThrow(/authentication failed/i)
    }
  })

  it("GCM-valid connect with empty required fields → rejected, no partial payload", async () => {
    // Encrypt a structurally-JSON-but-invalid payload (empty required strings)
    // with a real fragment key so the AEAD verifies — only the schema check
    // should reject it, proving we don't trust JSON.parse after the GCM auth.
    const fragmentKey = Buffer.alloc(16, 0x11)
    const badPayload = { version: "1.0:testnet", xmtpHandle: "", uuid: "" }
    const connect = await HandshakeConnectService.encrypt(
      badPayload as unknown as HandshakeConnectPayload,
      fragmentKey,
    )
    await expect(
      HandshakeConnectService.decrypt(connect, fragmentKey),
    ).rejects.toThrow(/authentication failed/i)
  })

  it("GCM-valid connect missing a required field → rejected, no partial payload", async () => {
    const fragmentKey = Buffer.alloc(16, 0x22)
    const badPayload = { version: "1.0:testnet", xmtpHandle: "0x" + "1".repeat(40) } // no uuid
    const connect = await HandshakeConnectService.encrypt(
      badPayload as unknown as HandshakeConnectPayload,
      fragmentKey,
    )
    await expect(
      HandshakeConnectService.decrypt(connect, fragmentKey),
    ).rejects.toThrow(/authentication failed/i)
  })
})

// Cross-package drift guard for the zk-money-web decrypt port.
//
// `packages/zk-money-web/src/lib/connectCrypto.ts` reimplements this service's
// decrypt half (the SPA is a standalone zero-`@obsidion`-dep bundle), pinned by
// the committed golden vector below. The SPA-side test alone would stay green
// if THIS service's scheme changed while the fixture lagged — so this test
// asserts the CURRENT decrypt still opens the committed fixture. If you change
// the AEAD scheme (HKDF info, sizes, wire layout), regenerate the fixture AND
// update the SPA port in lockstep.
describe("zk-money-web golden-vector parity (drift guard)", () => {
  it("the current decrypt opens the committed SPA fixture", async () => {
    const { readFileSync } = await import("fs")
    const fixturePath = new URL(
      "../../../zk-money-web/src/lib/__tests__/fixtures/connect-golden-vector.json",
      import.meta.url,
    )
    let raw: string
    try {
      raw = readFileSync(fixturePath, "utf8")
    } catch {
      throw new Error(
        "zk-money-web golden-vector fixture not found — the drift guard needs the SPA " +
          "package on disk. Regenerate via HandshakeConnectService.encrypt if it moved " +
          "(see the LOCKSTEP comment in HandshakeConnectService.ts).",
      )
    }
    const fixture = JSON.parse(raw) as {
      fragmentKeyB64url: string
      blobBase64: string
      expectedPayload: HandshakeConnectPayload
    }
    if (typeof fixture.fragmentKeyB64url !== "string" || typeof fixture.blobBase64 !== "string") {
      throw new Error("Golden-vector fixture fields missing — regenerate connect-golden-vector.json")
    }

    // base64url -> base64 (mirror the service's fragment-key plumbing).
    let b64 = fixture.fragmentKeyB64url.replace(/-/g, "+").replace(/_/g, "/")
    while (b64.length % 4) b64 += "="
    const fragmentKey = Buffer.from(b64, "base64")

    const payload = await HandshakeConnectService.decrypt(
      Buffer.from(fixture.blobBase64, "base64"),
      fragmentKey,
    )
    expect(payload).toEqual(fixture.expectedPayload)
  })
})
