import { Fr } from "@aztec/aztec.js/fields"
// @vitest-environment node
import { p256 } from "@noble/curves/p256"
import type { IStorageAdapter } from "@obsidion/front-core"
import { computeIntentsOnlySignatureHash, deriveMskFromPrfOutput } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  bytesToBase64Url,
  type PasskeyAssertRequest,
  type PasskeyAssertResult,
  type PasskeyCeremony,
  type PasskeyCreateRequest,
  type PasskeyCreateResult,
} from "../src/platform/auth/passkeyCeremony"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { getActiveCredentialId, setActiveCredentialId } from "../src/platform/storage/activeStorage"

class MemoryStorage implements IStorageAdapter {
  private map = new Map<string, string>()
  async getItem(key: string) {
    return this.map.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  async removeItem(key: string) {
    this.map.delete(key)
  }
  async clear() {
    this.map.clear()
  }
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))
}

/** Deterministic authenticator: real P-256 signatures, fixed PRF per credential. */
class FakeCeremony implements PasskeyCeremony {
  creds = new Map<string, { priv: Uint8Array; prf: Uint8Array }>()
  constructor(private opts: { prfAtCreate: boolean; prfAtAssert: boolean }) {}

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    const priv = p256.utils.randomPrivateKey()
    const credentialId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    const prf = crypto.getRandomValues(new Uint8Array(32))
    this.creds.set(credentialId, { priv, prf })
    void request
    return {
      credentialId,
      pubkey: p256.getPublicKey(priv, false).slice(1),
      prfFirst: this.opts.prfAtCreate ? prf : undefined,
      authenticatorAttachment: "platform",
    }
  }

  /** Every assertion's `credentialIds`, in order: what the browser would show a picker for. */
  asserts: (string[] | undefined)[] = []

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    this.asserts.push(request.credentialIds)
    const credentialId = request.credentialIds?.[0] ?? [...this.creds.keys()][0]!
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: bytesToBase64Url(request.challenge) }),
    )
    const authenticatorData = crypto.getRandomValues(new Uint8Array(37))
    const cdjHash = await sha256(clientDataJSON)
    const payload = new Uint8Array(37 + 32)
    payload.set(authenticatorData, 0)
    payload.set(cdjHash, 37)
    const signature = p256.sign(await sha256(payload), cred.priv)
    return {
      credentialId,
      prfFirst: request.prfFirstSalt && this.opts.prfAtAssert ? cred.prf : undefined,
      signatureDer: signature.toDERRawBytes(),
      authenticatorData,
      clientDataJSON,
    }
  }
}

function makeService(opts = { prfAtCreate: true, prfAtAssert: true }) {
  const ceremony = new FakeCeremony(opts)
  const storage = new MemoryStorage()
  const service = new WebAlphaAuthService({ storage, rpId: "localhost", ceremony })
  return { service, ceremony, storage }
}

describe("WebAlphaAuthService.createPasskey", () => {
  it("derives the MSK from the create-time PRF output (slot first)", async () => {
    const { service, ceremony } = makeService()
    const result = await service.createPasskey("@alice")
    const prf = ceremony.creds.get(result.credentialId)!.prf
    expect(result.secretKey.toString()).toBe(deriveMskFromPrfOutput(prf).toString())
    expect(result.prfSlot).toBe("first")
    expect(result.pubkey).toHaveLength(128)
    expect(result.authenticatorType).toBe("platform")
  })

  it("falls back to a chained assertion when create returns no PRF (security-key pattern)", async () => {
    const { service, ceremony } = makeService({ prfAtCreate: false, prfAtAssert: true })
    const result = await service.createPasskey("@alice")
    const prf = ceremony.creds.get(result.credentialId)!.prf
    expect(result.secretKey.toString()).toBe(deriveMskFromPrfOutput(prf).toString())
  })

  it("fails closed when the provider never returns PRF", async () => {
    const { service } = makeService({ prfAtCreate: false, prfAtAssert: false })
    await expect(service.createPasskey("@alice")).rejects.toThrow(/no PRF output/)
  })

  it("createPasskey after commitSecret derives a fresh MSK and leaves the committed one untouched", async () => {
    const { service, ceremony } = makeService()
    const first = await service.createPasskey("@alice")
    await service.commitSecret({ secretKey: first.secretKey, authProvider: first.authProvider })
    const second = await service.createPasskey("@alice")
    expect(second.credentialId).not.toBe(first.credentialId)
    const prf = ceremony.creds.get(second.credentialId)!.prf
    expect(second.secretKey.toString()).toBe(deriveMskFromPrfOutput(prf).toString())
    expect((await service.getSecretKey())?.toString()).toBe(first.secretKey.toString())
    expect(await service.getAuthProvider()).toBe(first.authProvider)
  })
})

describe("WebAlphaAuthService.recoverPasskey", () => {
  it("re-derives the MSK candidate and surfaces the persisted record", async () => {
    const { service } = makeService()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: "first",
      isMskRoot: true,
    })
    service.clear()

    const recovered = await service.recoverPasskey(created.credentialId)
    expect(recovered.candidates.first?.toString()).toBe(created.secretKey.toString())
    expect(recovered.expectedAddress).toBe("0xabc")
    expect(recovered.hasPersistedSlot).toBe(true)
    expect(recovered.pubkey).toBe(created.pubkey)
    expect(recovered.candidateSource).toBe("webauthn")
  })

  it("fails closed on a rotated (non-MSK-root) credential", async () => {
    const { service } = makeService()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      isMskRoot: false,
    })
    await expect(service.recoverPasskey(created.credentialId)).rejects.toThrow(/rotated signing/)
  })

  it("fresh browser (no record): recovers the pubkey from two assertions", async () => {
    const { service, ceremony } = makeService()
    const created = await service.createPasskey("@alice")
    // New service over EMPTY storage — same ceremony (the "synced credential").
    const fresh = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
    })
    const recovered = await fresh.recoverPasskey()
    expect(recovered.pubkey).toBe(created.pubkey)
    expect(recovered.candidates.first?.toString()).toBe(created.secretKey.toString())
    expect(recovered.expectedAddress).toBeUndefined()
    expect(recovered.preferredSlot).toBe("first")
  })
})

describe("WebAlphaAuthService key/session management", () => {
  it("getSecretKey is undefined until commitSecret (memory-only MSK)", async () => {
    const { service } = makeService()
    const created = await service.createPasskey("@alice")
    expect(await service.getSecretKey()).toBeUndefined()
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
    service.clear()
    expect(await service.getSecretKey()).toBeUndefined()
  })

  it("getDerivedKey: unknown domain throws pre-unlock; known domain derives 32 bytes post-commit", async () => {
    const { service } = makeService()
    await expect(service.getDerivedKey("nope")).rejects.toThrow(/Unknown derived-key domain/)
    await expect(service.getDerivedKey("pending-store")).rejects.toThrow(/MSK is not available/)
    const created = await service.createPasskey("@alice")
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    const key = await service.getDerivedKey("pending-store")
    expect(key).toHaveLength(32)
    expect(await service.getDerivedKey("pending-store")).toBe(key)
  })

  it("concurrent unlock() calls share one passkey ceremony", async () => {
    const { service, ceremony } = makeService()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      isMskRoot: true,
    })
    service.clear()

    const asserts = vi.spyOn(ceremony, "assert")
    await Promise.all([service.unlock(), service.unlock(), service.unlock()])
    expect(asserts).toHaveBeenCalledTimes(1)
    expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())

    // The shared promise is released, so a later lock can unlock again.
    service.clear()
    await service.unlock()
    expect(asserts).toHaveBeenCalledTimes(2)
  })

  it("getAuthProvider rebuilds from the persisted MSK-root record after clear()", async () => {
    const { service } = makeService()
    expect(await service.getAuthProvider()).toBeUndefined()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      isMskRoot: true,
    })
    service.clear()
    const provider = await service.getAuthProvider()
    expect(provider).toBeDefined()
    const [x, y] = await provider!.getPubkeys()
    expect(Buffer.concat([x, y]).toString("hex")).toBe(created.pubkey)
  })
})

describe("WebAlphaAuthService — one prompt, no picker", () => {
  it("recovery without an explicit id names the recorded root passkey to the authenticator", async () => {
    const { service, ceremony } = makeService()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: "first",
      isMskRoot: true,
    })
    service.clear()
    ceremony.asserts = []

    await service.recoverPasskey()
    expect(ceremony.asserts).toEqual([[created.credentialId]])
  })

  it("the setup witness is served from the recovery assertion: no second prompt", async () => {
    const { service, ceremony } = makeService()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      prfSlot: "first",
      isMskRoot: true,
    })
    service.clear()
    ceremony.asserts = []

    const recovered = await service.recoverPasskey(created.credentialId)
    expect(ceremony.asserts).toHaveLength(1)
    await recovered.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
    expect(ceremony.asserts).toHaveLength(1)
    // Any other message still signs for real.
    await recovered.authProvider.createAuthWit(Fr.random())
    expect(ceremony.asserts).toHaveLength(2)
  })

  it("adoptKnownPasskey: one assertion on the hinted credential, key checked against the signature", async () => {
    const { service, ceremony } = makeService()
    const created = await service.createPasskey("@alice")
    service.clear()
    ceremony.asserts = []

    const adopted = await service.adoptKnownPasskey({
      credentialId: created.credentialId,
      pubkeyHex: created.pubkey,
    })
    expect(ceremony.asserts).toEqual([[created.credentialId]])
    expect(adopted.pubkey).toBe(created.pubkey)
    expect(adopted.candidates.first?.toString()).toBe(created.secretKey.toString())
    await adopted.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
    expect(ceremony.asserts).toHaveLength(1)

    const other = await service.createPasskey("@bob")
    await expect(
      service.adoptKnownPasskey({ credentialId: created.credentialId, pubkeyHex: other.pubkey }),
    ).rejects.toThrow(/does not match/)
  })
})

describe("WebAlphaAuthService active session (localStorage-backed)", () => {
  const stubLocalStorage = () => {
    const map = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    })
    return () => vi.unstubAllGlobals()
  }

  it("commitSecret pins the session passkey; unlock prefers it over the newest root", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = makeService()
      const a = await service.createPasskey("@alice")
      await service.recordRecoveryMetadata({
        credentialId: a.credentialId,
        l2Address: "0xa",
        pubkey: a.pubkey,
        isMskRoot: true,
      })
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      expect(getActiveCredentialId()).toBe(a.credentialId)

      service.clear()
      const b = await service.createPasskey("@bob")
      await service.recordRecoveryMetadata({
        credentialId: b.credentialId,
        l2Address: "0xb",
        pubkey: b.pubkey,
        isMskRoot: true,
      })
      // Bob is now the newest root on the device, but Alice's session is the active one.
      setActiveCredentialId(a.credentialId)
      service.clear()
      await service.unlock()
      expect((await service.getSecretKey())?.toString()).toBe(a.secretKey.toString())
    } finally {
      restore()
    }
  })

  it("a failed recovery never moves the session passkey", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = makeService()
      const a = await service.createPasskey("@alice")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      service.clear()
      const second = await service.createPasskey("@alice")
      await service.recordRecoveryMetadata({
        credentialId: second.credentialId,
        l2Address: "0xa",
        pubkey: second.pubkey,
        isMskRoot: false,
      })
      await expect(service.recoverPasskey(second.credentialId)).rejects.toThrow(/rotated signing/)
      expect(getActiveCredentialId()).toBe(a.credentialId)
    } finally {
      restore()
    }
  })
})
