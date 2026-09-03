import { Fr } from "@aztec/aztec.js/fields"
// @vitest-environment node
import { p256 } from "@noble/curves/p256"
import { hmac } from "@noble/hashes/hmac"
import { sha256 as nobleSha256 } from "@noble/hashes/sha256"
import type { IStorageAdapter } from "@obsidion/front-core"
import { MSK_PRF_SALT, computeIntentsOnlySignatureHash, deriveMskFromPrfOutput } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  bytesToBase64Url,
  type PasskeyAssertRequest,
  type PasskeyAssertResult,
  type PasskeyAttachment,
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

/**
 * Which PRF a fake provider returns, by manager and by the route the request took. Mirrors the
 * measured table: the requesting browser applies K once; iCloud and GPM apply K again inside the
 * provider on the local route (GPM also over cross-device), 1Password never does. K is computed
 * here independently of the sdk's `contextualize` so a defect there cannot cancel out.
 */
export type FakeManager = "icloud" | "1password" | "gpm"
export type FakeRoute = "local" | "cross-device"

const K_PREFIX = new TextEncoder().encode("WebAuthn PRF")
function contextualiseLocal(x: Uint8Array): Uint8Array {
  const buf = new Uint8Array(K_PREFIX.length + 1 + x.length)
  buf.set(K_PREFIX, 0)
  buf[K_PREFIX.length] = 0
  buf.set(x, K_PREFIX.length + 1)
  return nobleSha256(buf)
}

/** How many times K is applied to the salt the wallet sent before the provider's HMAC sees it. */
function hashesFor(manager: FakeManager, route: FakeRoute): number {
  if (manager === "1password") return route === "local" ? 0 : 1
  if (manager === "gpm") return route === "local" ? 1 : 2
  return 1
}

export function fakePrf(secret: Uint8Array, salt: Uint8Array, manager: FakeManager, route: FakeRoute) {
  let input = salt
  for (let i = 0; i < hashesFor(manager, route); i++) input = contextualiseLocal(input)
  return hmac(nobleSha256, secret, input)
}

export type FakeCeremonyOptions = {
  prfAtCreate?: boolean
  prfAtAssert?: boolean
  manager?: FakeManager
  route?: FakeRoute
  /** Overrides the attachment the route implies; `null` reports none. */
  attachment?: PasskeyAttachment | null
  backupEligible?: boolean
  /** When false the provider returns only `first`, as a one-salt provider would. */
  secondSlot?: boolean
  /** When false the create response carries no readable authenticator data. */
  createAuthData?: boolean
}

/** Deterministic authenticator: real P-256 signatures, PRF from a per-credential secret. */
class FakeCeremony implements PasskeyCeremony {
  creds = new Map<string, { priv: Uint8Array; secret: Uint8Array }>()
  creates: PasskeyCreateRequest[] = []
  assertRequests: PasskeyAssertRequest[] = []
  /** Every assertion's `credentialIds`, in order: what the browser would show a picker for. */
  asserts: (string[] | undefined)[] = []
  opts: Required<FakeCeremonyOptions>

  constructor(opts: FakeCeremonyOptions = {}) {
    this.opts = {
      prfAtCreate: true,
      prfAtAssert: true,
      manager: "icloud",
      route: "local",
      attachment: undefined as unknown as PasskeyAttachment,
      backupEligible: true,
      secondSlot: true,
      createAuthData: true,
      ...opts,
    }
  }

  private attachment(): PasskeyAttachment | undefined {
    if (this.opts.attachment === null) return undefined
    if (this.opts.attachment) return this.opts.attachment
    return this.opts.route === "local" ? "platform" : "cross-platform"
  }

  /** The PRF this fake returns for `slot` on its current route (what the wallet's salt yields). */
  prfFor(credentialId: string, slot: "first" | "second", route = this.opts.route): Uint8Array {
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const salt = slot === "first" ? MSK_PRF_SALT : contextualiseLocal(MSK_PRF_SALT)
    return fakePrf(cred.secret, salt, this.opts.manager, route)
  }

  private prfOutputs(credentialId: string, request: { prfFirstSalt?: Uint8Array; prfSecondSalt?: Uint8Array }) {
    const cred = this.creds.get(credentialId)!
    const out: { prfFirst?: Uint8Array; prfSecond?: Uint8Array } = {}
    if (request.prfFirstSalt) {
      out.prfFirst = fakePrf(cred.secret, request.prfFirstSalt, this.opts.manager, this.opts.route)
    }
    if (request.prfSecondSalt && this.opts.secondSlot) {
      out.prfSecond = fakePrf(cred.secret, request.prfSecondSalt, this.opts.manager, this.opts.route)
    }
    return out
  }

  private authData(): Uint8Array {
    const buf = crypto.getRandomValues(new Uint8Array(37))
    buf[32] = this.opts.backupEligible ? 0x1d : 0x05
    return buf
  }

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    this.creates.push(request)
    const priv = p256.utils.randomPrivateKey()
    const credentialId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    this.creds.set(credentialId, { priv, secret: crypto.getRandomValues(new Uint8Array(32)) })
    return {
      credentialId,
      pubkey: p256.getPublicKey(priv, false).slice(1),
      ...(this.opts.prfAtCreate ? this.prfOutputs(credentialId, request) : {}),
      authenticatorAttachment: this.attachment(),
      backupEligible: this.opts.createAuthData ? this.opts.backupEligible : undefined,
    }
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    this.asserts.push(request.credentialIds)
    this.assertRequests.push(request)
    const credentialId = request.credentialIds?.[0] ?? [...this.creds.keys()][0]!
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: bytesToBase64Url(request.challenge) }),
    )
    const authenticatorData = this.authData()
    const cdjHash = await sha256(clientDataJSON)
    const payload = new Uint8Array(37 + 32)
    payload.set(authenticatorData, 0)
    payload.set(cdjHash, 37)
    const signature = p256.sign(await sha256(payload), cred.priv)
    return {
      credentialId,
      ...(this.opts.prfAtAssert ? this.prfOutputs(credentialId, request) : {}),
      authenticatorAttachment: this.attachment(),
      backupEligible: this.opts.backupEligible,
      signatureDer: signature.toDERRawBytes(),
      authenticatorData,
      clientDataJSON,
    }
  }
}

function makeService(opts: FakeCeremonyOptions = {}) {
  const ceremony = new FakeCeremony(opts)
  const storage = new MemoryStorage()
  const service = new WebAlphaAuthService({ storage, rpId: "localhost", ceremony })
  return { service, ceremony, storage }
}

describe("WebAlphaAuthService.createPasskey", () => {
  it("derives the MSK from the create-time PRF output (slot first)", async () => {
    const { service, ceremony } = makeService()
    const result = await service.createPasskey("@alice")
    const prf = ceremony.prfFor(result.credentialId, "first")
    expect(result.secretKey.toString()).toBe(deriveMskFromPrfOutput(prf).toString())
    expect(result.prfSlot).toBe("first")
    expect(result.pubkey).toHaveLength(128)
    expect(result.authenticatorType).toBe("platform")
  })

  it("falls back to a chained assertion when create returns no PRF (security-key pattern)", async () => {
    const { service, ceremony } = makeService({ prfAtCreate: false, prfAtAssert: true })
    const result = await service.createPasskey("@alice")
    const prf = ceremony.prfFor(result.credentialId, "first")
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
    const prf = ceremony.prfFor(second.credentialId, "first")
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
