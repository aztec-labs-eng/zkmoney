import { Fr } from "@aztec/aztec.js/fields"
// @vitest-environment node
import { computeIntentsOnlySignatureHash, deriveMskFromPrfOutput } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import type { DevicePosture } from "../src/platform/auth/devicePosture"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import type { HandoffMaterial } from "../src/platform/storage/handoffMaterial"
import {
  boundSession,
  clearActiveStorage,
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
  writeCachedMsk,
} from "../src/platform/storage/activeStorage"
import {
  FakePasskeyCeremony,
  type FakeCeremonyOptions,
  MemoryStorage,
} from "./support/fakePasskeyCeremony"

type ServiceOptions = FakeCeremonyOptions & { posture?: DevicePosture }

function makeService({ posture = "laptop", ...fake }: ServiceOptions = {}) {
  const ceremony = new FakePasskeyCeremony(fake)
  const storage = new MemoryStorage()
  const service = new WebAlphaAuthService({
    storage,
    rpId: "localhost",
    ceremony,
    posture: () => posture,
  })
  return { service, ceremony, storage }
}

/** A laptop whose ceremonies a phone answers over the cross-device route. */
const laptop = (opts: FakeCeremonyOptions = {}) =>
  makeService({ posture: "laptop", route: "cross-device", ...opts })
/** A phone using its own passkey. */
const phone = (opts: FakeCeremonyOptions = {}) =>
  makeService({ posture: "phone", route: "local", ...opts })

const msk = (bytes: Uint8Array) => deriveMskFromPrfOutput(bytes).toString()

/** Address derivation that recognises exactly one master key. */
const deriveFor = (expected: Fr, address: string) => async (candidate: Fr) =>
  candidate.toString() === expected.toString() ? address : "0xother"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const stubLocalStorage = () => {
  const map = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  })
  return () => vi.unstubAllGlobals()
}

async function record(
  service: WebAlphaAuthService,
  created: Awaited<ReturnType<WebAlphaAuthService["createPasskey"]>>,
  l2Address: string,
) {
  await service.recordRecoveryMetadata({
    credentialId: created.credentialId,
    l2Address,
    pubkey: created.pubkey,
    prfSlot: created.prfSlot,
    isMskRoot: true,
  })
}

describe("WebAlphaAuthService.createPasskey", () => {
  it("laptop: asks a phone for the passkey and binds the account to slot first", async () => {
    const { service, ceremony } = laptop()
    const result = await service.createPasskey("@alice")
    expect(result.secretKey.toString()).toBe(msk(ceremony.prfFor(result.credentialId, "first")))
    expect(result.prfSlot).toBe("first")
    expect(result.authenticatorType).toBe("platform")
    expect(result.pubkey).toHaveLength(128)
    const request = ceremony.creates[0]!
    expect(request.authenticatorAttachment).toBe("cross-platform")
    expect(request.hints).toEqual(["hybrid"])
    expect(request.prfFirstSalt).toBeDefined()
    expect(request.prfSecondSalt).toBeDefined()
  })

  it("phone: uses its own passkey and binds the account to slot second", async () => {
    const { service, ceremony } = phone()
    const result = await service.createPasskey("@alice")
    expect(result.secretKey.toString()).toBe(msk(ceremony.prfFor(result.credentialId, "second")))
    expect(result.prfSlot).toBe("second")
    const request = ceremony.creates[0]!
    expect(request.authenticatorAttachment).toBe("platform")
    expect(request.hints).toBeUndefined()
  })

  it("laptop: a passkey answered locally is refused before any further prompt", async () => {
    const { service, ceremony } = makeService({ posture: "laptop", route: "local" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "PhoneRequiredError",
    })
    expect(ceremony.assertRequests).toHaveLength(0)
  })

  it("phone: a passkey answered by another device is refused", async () => {
    const { service } = makeService({ posture: "phone", route: "cross-device" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "LocalPasskeyRequiredError",
    })
  })

  it("laptop: the chained assertion must come over the same route as creation", async () => {
    const { service } = laptop({ prfAtCreate: false, assertAttachment: "platform" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "PhoneRequiredError",
    })
  })

  it("phone: the chained assertion must come over the same route as creation", async () => {
    const { service } = phone({ prfAtCreate: false, assertAttachment: "cross-platform" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "LocalPasskeyRequiredError",
    })
  })

  it("refuses a device-bound passkey on either posture", async () => {
    await expect(
      laptop({ backupEligible: false }).service.createPasskey("@a"),
    ).rejects.toMatchObject({ name: "DeviceBoundPasskeyError" })
    await expect(
      phone({ backupEligible: false }).service.createPasskey("@a"),
    ).rejects.toMatchObject({
      name: "DeviceBoundPasskeyError",
    })
  })

  it("an unreadable backup flag after the chained assertion counts as device-bound", async () => {
    const { service, ceremony } = laptop({ createAuthData: false, backupEligible: "unknown" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "DeviceBoundPasskeyError",
    })
    // The flag was unreadable at create, so the chained assertion ran and was also unreadable.
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("phone: a provider that evaluates one salt only is refused", async () => {
    const { service } = phone({ secondSlot: false })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({
      name: "SingleSaltProviderError",
    })
  })

  it("a create response without PRF or flags is replaced whole by one chained assertion", async () => {
    const { service, ceremony } = laptop({ prfAtCreate: false, createAuthData: false })
    const result = await service.createPasskey("@alice")
    expect(result.secretKey.toString()).toBe(msk(ceremony.prfFor(result.credentialId, "first")))
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(ceremony.assertRequests[0]!.prfSecondSalt).toBeDefined()
    // The chained assertion signed the setup message, so the first witness costs no prompt.
    await result.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("no PRF from create nor the chained assertion is a hard stop, and the next attempt is fresh", async () => {
    const { service, ceremony } = laptop({ prfAtCreate: false, prfAtAssert: false })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({ name: "NoPrfError" })
    await expect(service.createPasskey("@alice")).rejects.toMatchObject({ name: "NoPrfError" })
    expect(ceremony.creates).toHaveLength(2)
    expect(await service.getSecretKey()).toBeUndefined()
  })

  it("createPasskey after commitSecret derives a fresh MSK and leaves the committed one untouched", async () => {
    const { service, ceremony } = laptop()
    const first = await service.createPasskey("@alice")
    await service.commitSecret({ secretKey: first.secretKey, authProvider: first.authProvider })
    const second = await service.createPasskey("@alice")
    expect(second.credentialId).not.toBe(first.credentialId)
    expect(second.secretKey.toString()).toBe(msk(ceremony.prfFor(second.credentialId, "first")))
    expect((await service.getSecretKey())?.toString()).toBe(first.secretKey.toString())
    expect(await service.getAuthProvider()).toBe(first.authProvider)
  })
})

describe("WebAlphaAuthService.recoverPasskey", () => {
  it("returns both candidates and surfaces the persisted record", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()

    const recovered = await service.recoverPasskey(created.credentialId)
    expect(recovered.candidates.first?.toString()).toBe(created.secretKey.toString())
    expect(recovered.candidates.second?.toString()).toBe(
      msk(ceremony.prfFor(created.credentialId, "second")),
    )
    expect(recovered.expectedAddress).toBe("0xabc")
    expect(recovered.preferredSlot).toBe("first")
    expect(recovered.hasPersistedSlot).toBe(true)
    expect(recovered.pubkey).toBe(created.pubkey)
    expect(recovered.candidateSource).toBe("webauthn")
    expect(recovered.authenticatorType).toBe("platform")
    const request = ceremony.assertRequests.at(-1)!
    expect(request.prfFirstSalt).toBeDefined()
    expect(request.prfSecondSalt).toBeDefined()
    expect(request.hints).toEqual(["hybrid"])
  })

  it("laptop: a locally answered assertion is refused and nothing moves", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const created = await service.createPasskey("@alice")
      await record(service, created, "0xabc")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      ceremony.opts.route = "local"
      await expect(service.recoverPasskey(created.credentialId)).rejects.toMatchObject({
        name: "PhoneRequiredError",
      })
      expect(await service.getSecretKey()).toBeUndefined()
      expect(getActiveCredentialId()).toBe(created.credentialId)
    } finally {
      restore()
    }
  })

  it("phone: its own passkey is accepted and no hint is sent", async () => {
    const { service, ceremony } = phone()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    const recovered = await service.recoverPasskey(created.credentialId)
    expect(recovered.candidates.second?.toString()).toBe(created.secretKey.toString())
    expect(recovered.preferredSlot).toBe("second")
    expect(ceremony.assertRequests.at(-1)!.hints).toBeUndefined()
  })

  it("refuses a device-bound passkey at recovery", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    ceremony.opts.backupEligible = false
    await expect(service.recoverPasskey(created.credentialId)).rejects.toMatchObject({
      name: "DeviceBoundPasskeyError",
    })
  })

  it("fails closed on a rotated (non-MSK-root) credential", async () => {
    const { service } = laptop()
    const created = await service.createPasskey("@alice")
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      isMskRoot: false,
    })
    await expect(service.recoverPasskey(created.credentialId)).rejects.toMatchObject({
      name: "RotatedCredentialError",
    })
  })

  it("fresh browser (no record): two assertions recover the key, both candidates come back", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    // New service over EMPTY storage — same ceremony (the "synced credential").
    const fresh = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    ceremony.assertRequests = []
    const recovered = await fresh.recoverPasskey()
    expect(ceremony.assertRequests).toHaveLength(2)
    expect(recovered.pubkey).toBe(created.pubkey)
    expect(recovered.candidates.first?.toString()).toBe(created.secretKey.toString())
    expect(recovered.candidates.second).toBeDefined()
    expect(recovered.expectedAddress).toBeUndefined()
    expect(recovered.preferredSlot).toBe("first")
  })

  it("fresh browser on a phone prefers the slot the local route implies", async () => {
    const { ceremony } = phone()
    const owner = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "phone",
    })
    await owner.createPasskey("@alice")
    const fresh = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "phone",
    })
    expect((await fresh.recoverPasskey()).preferredSlot).toBe("second")
  })
})

describe("WebAlphaAuthService.unlock", () => {
  it("commits the candidate whose address matches this browser's record, on either slot", async () => {
    const restore = stubLocalStorage()
    try {
      for (const make of [laptop, phone]) {
        const { service } = make()
        const created = await service.createPasskey("@alice")
        await record(service, created, "0xacct")
        await service.commitSecret({
          secretKey: created.secretKey,
          authProvider: created.authProvider,
        })
        service.clear()
        await service.unlock(deriveFor(created.secretKey, "0xacct"))
        expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
      }
    } finally {
      restore()
    }
  })

  it("refuses when neither candidate derives the recorded address", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = laptop()
      const created = await service.createPasskey("@alice")
      await record(service, created, "0xacct")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      await expect(service.unlock(async () => "0xnever")).rejects.toThrow(/does not match/)
      expect(await service.getSecretKey()).toBeUndefined()
    } finally {
      restore()
    }
  })

  it("an active credential with no record goes to /enter, not to a ceremony", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      setActiveCredentialId("unknown-credential")
      await expect(service.unlock(async () => "0x")).rejects.toThrow(/enter with your passkey/)
      expect(ceremony.assertRequests).toHaveLength(0)
    } finally {
      restore()
    }
  })

  it("never falls back to the newest root when the active credential is missing", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const a = await service.createPasskey("@alice")
      await record(service, a, "0xa")
      const b = await service.createPasskey("@bob")
      await record(service, b, "0xb")
      setActiveStorageId("storage-of-a")
      await expect(service.unlock(async () => "0xb")).rejects.toThrow(/enter with your passkey/)
      expect(ceremony.assertRequests).toHaveLength(0)
      expect(getActiveStorageId()).toBe("storage-of-a")
      expect(await service.getSecretKey()).toBeUndefined()
    } finally {
      restore()
    }
  })

  it("concurrent unlock() calls share one passkey ceremony", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const created = await service.createPasskey("@alice")
      await record(service, created, "0xacct")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      const derive = deriveFor(created.secretKey, "0xacct")
      const asserts = vi.spyOn(ceremony, "assert")
      await Promise.all([service.unlock(derive), service.unlock(derive), service.unlock(derive)])
      expect(asserts).toHaveBeenCalledTimes(1)
      expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())

      // The shared promise is released, so a later lock can unlock again.
      service.clear()
      await service.unlock(derive)
      expect(asserts).toHaveBeenCalledTimes(2)
    } finally {
      restore()
    }
  })

  it("a prompt that outlives a logout elsewhere writes nothing back", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const created = await service.createPasskey("@alice")
      await record(service, created, "0xacct")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      const { clearActiveStorage } = await import("../src/platform/storage/activeStorage")
      const assert = ceremony.assert.bind(ceremony)
      let release!: () => void
      vi.spyOn(ceremony, "assert").mockImplementationOnce(async (request) => {
        await new Promise<void>((resolve) => (release = resolve))
        return assert(request)
      })
      const pending = service.unlock(deriveFor(created.secretKey, "0xacct"))
      await flush()
      // Another tab logged out while the prompt was up; its storage event has not arrived yet.
      clearActiveStorage()
      release()
      await expect(pending).rejects.toMatchObject({ name: "SessionChangedError" })
      expect(service.isUnlocked()).toBe(false)
      expect(getActiveStorageId()).toBeNull()
      expect(readCachedMsk()).toBeNull()
    } finally {
      restore()
    }
  })

  it("a prompt that outlives a commit in this tab leaves the newer key in place", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const a = await service.createPasskey("@alice")
      await record(service, a, "0xa")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      service.clear()
      const assert = ceremony.assert.bind(ceremony)
      let release!: () => void
      vi.spyOn(ceremony, "assert").mockImplementationOnce(async (request) => {
        await new Promise<void>((resolve) => (release = resolve))
        return assert(request)
      })
      const pending = service.unlock(deriveFor(a.secretKey, "0xa"))
      await flush()
      const b = await service.createPasskey("@bob")
      await record(service, b, "0xb")
      await service.commitSecret({ secretKey: b.secretKey, authProvider: b.authProvider })
      release()
      await expect(pending).rejects.toMatchObject({ name: "SessionChangedError" })
      expect((await service.getSecretKey())?.toString()).toBe(b.secretKey.toString())
      expect(readCachedMsk()?.credentialId).toBe(b.credentialId)
    } finally {
      restore()
    }
  })

  it("unlocks the session's passkey, not the newest root on the device", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = laptop()
      const a = await service.createPasskey("@alice")
      await record(service, a, "0xa")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      expect(getActiveCredentialId()).toBe(a.credentialId)

      service.clear()
      const b = await service.createPasskey("@bob")
      await record(service, b, "0xb")
      // Bob is now the newest root on the device, but Alice's session is the active one.
      setActiveCredentialId(a.credentialId)
      service.clear()
      await service.unlock(deriveFor(a.secretKey, "0xa"))
      expect((await service.getSecretKey())?.toString()).toBe(a.secretKey.toString())
    } finally {
      restore()
    }
  })

  it("asserts against this tab's bound passkey, and writes nothing over a pointer another tab moved", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      const a = await service.createPasskey("@alice")
      await record(service, a, "0xa")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      service.clear()
      const b = await service.createPasskey("@bob")
      await record(service, b, "0xb")
      // Another tab entered Bob; its storage event has not reached this tab, which is bound to Alice.
      setActiveCredentialId(b.credentialId)
      service.clear()
      await expect(service.unlock(deriveFor(a.secretKey, "0xa"))).rejects.toMatchObject({
        name: "SessionChangedError",
      })
      expect(ceremony.assertRequests.at(-1)?.credentialIds).toEqual([a.credentialId])
      expect(service.isUnlocked()).toBe(false)
      expect(getActiveCredentialId()).toBe(b.credentialId)
    } finally {
      restore()
    }
  })

  it("a failed recovery never moves the session passkey", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = laptop()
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
      await expect(service.recoverPasskey(second.credentialId)).rejects.toMatchObject({
        name: "RotatedCredentialError",
      })
      expect(getActiveCredentialId()).toBe(a.credentialId)
    } finally {
      restore()
    }
  })
})

describe("WebAlphaAuthService key/session management", () => {
  it("getSecretKey is undefined until commitSecret (memory-only MSK)", async () => {
    const { service } = laptop()
    const created = await service.createPasskey("@alice")
    expect(await service.getSecretKey()).toBeUndefined()
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
    service.clear()
    expect(await service.getSecretKey()).toBeUndefined()
  })

  it("getDerivedKey: unknown domain throws pre-unlock; known domain derives 32 bytes post-commit", async () => {
    const { service } = laptop()
    await expect(service.getDerivedKey("nope")).rejects.toThrow(/Unknown derived-key domain/)
    await expect(service.getDerivedKey("pending-store")).rejects.toThrow(/MSK is not available/)
    const created = await service.createPasskey("@alice")
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    const key = await service.getDerivedKey("pending-store")
    expect(key).toHaveLength(32)
    expect(await service.getDerivedKey("pending-store")).toBe(key)
  })

  it("getAuthProvider rebuilds from the persisted MSK-root record after clear()", async () => {
    const { service } = laptop()
    expect(await service.getAuthProvider()).toBeUndefined()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    const provider = await service.getAuthProvider()
    expect(provider).toBeDefined()
    const [x, y] = await provider!.getPubkeys()
    expect(Buffer.concat([x, y]).toString("hex")).toBe(created.pubkey)
  })

  it("a signature while locked signs for real, reads no PRF, and leaves the session locked", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    const provider = (await service.getAuthProvider())!
    ceremony.assertRequests = []
    ceremony.opts.route = "local"
    const witness = await provider.createAuthWit(Fr.random())
    expect(witness).toBeDefined()
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(ceremony.assertRequests[0]!.prfFirstSalt).toBeUndefined()
    expect(ceremony.assertRequests[0]!.prfSecondSalt).toBeUndefined()
    expect(await service.getSecretKey()).toBeUndefined()
  })
})

describe("WebAlphaAuthService — one prompt, no picker", () => {
  it("recovery without an explicit id names the recorded root passkey to the authenticator", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    ceremony.asserts = []

    await service.recoverPasskey()
    expect(ceremony.asserts).toEqual([[created.credentialId]])
  })

  it("the setup witness is served from the recovery assertion: no second prompt", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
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
    const { service, ceremony } = laptop()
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
    expect(adopted.candidates.second).toBeDefined()
    await adopted.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
    expect(ceremony.asserts).toHaveLength(1)

    const other = await service.createPasskey("@bob")
    await expect(
      service.adoptKnownPasskey({ credentialId: created.credentialId, pubkeyHex: other.pubkey }),
    ).rejects.toThrow(/does not match/)
  })

  it("adoptKnownPasskey refuses a device-bound passkey", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    ceremony.opts.backupEligible = false
    await expect(
      service.adoptKnownPasskey({ credentialId: created.credentialId, pubkeyHex: created.pubkey }),
    ).rejects.toMatchObject({ name: "DeviceBoundPasskeyError" })
  })

  it("adoptKnownPasskey honours this browser's record: its address anchors, a rotated credential is refused", async () => {
    const { service } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xalice")
    service.clear()
    const hint = { credentialId: created.credentialId, pubkeyHex: created.pubkey }

    const adopted = await service.adoptKnownPasskey(hint)
    expect(adopted.expectedAddress).toBe("0xalice")
    expect(adopted.preferredSlot).toBe("first")
    expect(adopted.hasPersistedSlot).toBe(true)

    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xalice",
      pubkey: created.pubkey,
      isMskRoot: false,
    })
    await expect(service.adoptKnownPasskey(hint)).rejects.toMatchObject({
      name: "RotatedCredentialError",
    })
  })
})

describe("WebAlphaAuthService cached key restore", () => {
  const ADDR = `0x${"aa".repeat(32)}`

  /** A session committed with its passkey, and a second instance over the same storage. */
  async function committed(opts: { address?: string } = {}) {
    const restore = stubLocalStorage()
    const { service, ceremony, storage } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, opts.address ?? ADDR)
    await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
    const fresh = new WebAlphaAuthService({
      storage,
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    const snapshot = {
      kind: "webauthn" as const,
      credentialId: created.credentialId,
      pubkey: created.pubkey,
      address: ADDR,
    }
    const inject = (
      over: {
        derive?: (msk: Fr) => Promise<string>
        read?: () => Promise<typeof snapshot | null | { kind: "other" }>
      } = {},
    ) => {
      fresh.setAddressDeriver(over.derive ?? deriveFor(created.secretKey, ADDR))
      fresh.setAccountReader(over.read ?? (async () => snapshot))
    }
    const ceremonies = () => ceremony.assertRequests.length
    return { restore, service, ceremony, storage, created, fresh, inject, snapshot, ceremonies }
  }

  it("commit writes the cache next to the pointers", async () => {
    const { restore, created } = await committed()
    try {
      const cache = JSON.parse(localStorage.getItem("webwallet.msk")!)
      expect(cache).toEqual({
        v: 1,
        storageId: getActiveStorageId(),
        credentialId: created.credentialId,
        msk: created.secretKey.toString(),
      })
      expect(getActiveCredentialId()).toBe(created.credentialId)
    } finally {
      restore()
    }
  })

  it("a fresh instance restores the key and the record's provider with no ceremony", async () => {
    const { restore, created, fresh, inject, ceremonies } = await committed()
    try {
      const before = ceremonies()
      inject()
      expect((await fresh.getSecretKey())?.toString()).toBe(created.secretKey.toString())
      expect(fresh.isUnlocked()).toBe(true)
      const provider = await fresh.getAuthProvider()
      const [x, y] = await provider!.getPubkeys()
      expect(Buffer.concat([x, y]).toString("hex")).toBe(created.pubkey)
      expect(ceremonies()).toBe(before)
    } finally {
      restore()
    }
  })

  it("two roots on the browser: the restored provider is the active credential's, not the newest", async () => {
    const { restore, created, fresh, inject, storage, ceremony } = await committed()
    try {
      // A newer root passkey made on this browser for another account.
      const other = new WebAlphaAuthService({
        storage,
        rpId: "localhost",
        ceremony,
        posture: () => "laptop",
      })
      const newer = await other.createPasskey("@bob")
      await record(other, newer, `0x${"bb".repeat(32)}`)
      // Before the wallet exists a recorded root is all the service has to sign with; the proved
      // cache replaces it.
      const early = await fresh.getAuthProvider()
      expect(early).toBeDefined()
      expect(fresh.isUnlocked()).toBe(false)
      inject()
      const provider = await fresh.getAuthProvider()
      expect(provider).not.toBe(early)
      const [x, y] = await provider!.getPubkeys()
      expect(Buffer.concat([x, y]).toString("hex")).toBe(created.pubkey)
      expect(created.pubkey).not.toBe(newer.pubkey)
    } finally {
      restore()
    }
  })

  it("unlock() takes the proved cache before any ceremony", async () => {
    const { restore, created, fresh, inject, ceremonies } = await committed()
    try {
      const before = ceremonies()
      inject()
      await fresh.unlock(deriveFor(created.secretKey, ADDR))
      expect(fresh.isUnlocked()).toBe(true)
      expect(ceremonies()).toBe(before)
    } finally {
      restore()
    }
  })

  it("restores nothing until the wallet has injected a deriver and a reader", async () => {
    const { restore, fresh } = await committed()
    try {
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(localStorage.getItem("webwallet.msk")).not.toBeNull()
    } finally {
      restore()
    }
  })

  it.each([
    ["the storage pointer moved", () => setActiveStorageId("someone-else")],
    ["the credential pointer moved", () => setActiveCredentialId("someone-else")],
  ])(
    "%s: the cache is dropped, this tab's own pointers stay, the service stays locked",
    async (_name, disturb) => {
      const { restore, fresh, inject } = await committed()
      try {
        const { bindSession, getActiveStorageId: sid } = await import(
          "../src/platform/storage/activeStorage"
        )
        disturb()
        const session = { storageId: sid()!, credentialId: getActiveCredentialId() }
        bindSession(session)
        inject()
        expect(await fresh.getSecretKey()).toBeUndefined()
        expect(localStorage.getItem("webwallet.msk")).toBeNull()
        expect(getActiveStorageId()).toBe(session.storageId)
        expect(boundSession()).toEqual(session)
      } finally {
        restore()
      }
    },
  )

  it("no record, a record without an address, or a rotated record: dropped and locked", async () => {
    for (const shape of ["missing", "no-address", "rotated"] as const) {
      const { restore, fresh, inject, storage, created } = await committed()
      try {
        const { WebPasskeyIdentityMap } = await import("../src/platform/auth/WebPasskeyIdentityMap")
        const map = new WebPasskeyIdentityMap(storage, "localhost")
        if (shape === "missing") await map.clear()
        if (shape === "no-address") {
          await map.upsert({
            credentialId: created.credentialId,
            l2Address: "",
            pubkey: created.pubkey,
            isMskRoot: true,
          })
        }
        if (shape === "rotated") {
          await map.upsert({
            credentialId: created.credentialId,
            l2Address: ADDR,
            pubkey: created.pubkey,
            isMskRoot: false,
          })
        }
        inject()
        expect(await fresh.getSecretKey()).toBeUndefined()
        expect(localStorage.getItem("webwallet.msk")).toBeNull()
      } finally {
        restore()
      }
    }
  })

  it("a key that does not re-derive the storage id is dropped", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      const cache = JSON.parse(localStorage.getItem("webwallet.msk")!)
      cache.msk = Fr.random().toString()
      localStorage.setItem("webwallet.msk", JSON.stringify(cache))
      inject()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
    } finally {
      restore()
    }
  })

  it.each([
    ["another address", (s: { address: string }) => ({ ...s, address: `0x${"cc".repeat(32)}` })],
    ["another passkey key", (s: { pubkey: string }) => ({ ...s, pubkey: "ff".repeat(64) })],
    ["another credential", (s: { credentialId: string }) => ({ ...s, credentialId: "cred-other" })],
    ["a non-passkey account", () => ({ kind: "other" as const })],
    ["no stored account", () => null],
  ])("a stored account with %s is a mismatch: dropped and locked", async (_name, twist) => {
    const { restore, fresh, inject, snapshot } = await committed()
    try {
      inject({ read: async () => twist(snapshot) as never })
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(fresh.isUnlocked()).toBe(false)
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
      expect(getActiveStorageId()).toBeNull()
    } finally {
      restore()
    }
  })

  it("a key deriving another address than the record's is dropped", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      inject({ derive: async () => `0x${"dd".repeat(32)}` })
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
    } finally {
      restore()
    }
  })

  it("a wallet that cannot answer leaves the cache for the next attempt", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      inject({
        derive: async () => {
          throw new Error("pxe down")
        },
      })
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(localStorage.getItem("webwallet.msk")).not.toBeNull()
      expect(getActiveStorageId()).not.toBeNull()
    } finally {
      restore()
    }
  })

  it("a commit that lands during a restore wins, and the cache reflects it", async () => {
    const { restore, fresh, inject, created, ceremony, storage } = await committed()
    try {
      let release!: () => void
      inject({
        derive: (msk) =>
          new Promise<string>((resolve) => {
            release = () => resolve(msk.equals(created.secretKey) ? ADDR : "0xother")
          }),
      })
      const pending = fresh.getSecretKey()
      await flush()
      // The user finished a ceremony for another account in this tab meanwhile.
      const other = new WebAlphaAuthService({
        storage,
        rpId: "localhost",
        ceremony,
        posture: () => "laptop",
      })
      const newer = await other.createPasskey("@bob")
      fresh.setAddressDeriver(async () => ADDR)
      await fresh.commitSecret({
        secretKey: newer.secretKey,
        authProvider: fresh.providerFor({
          credentialId: newer.credentialId,
          pubkeyHex: newer.pubkey,
        }),
      })
      release()
      expect((await pending)?.toString()).toBe(newer.secretKey.toString())
      expect(JSON.parse(localStorage.getItem("webwallet.msk")!).msk).toBe(
        newer.secretKey.toString(),
      )
    } finally {
      restore()
    }
  })

  it("a sign-out that lands during a restore leaves the service locked", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      let release!: () => void
      inject({ derive: () => new Promise<string>((resolve) => (release = () => resolve(ADDR))) })
      const pending = fresh.getSecretKey()
      await flush()
      const { clearActiveStorage, bindSession } = await import(
        "../src/platform/storage/activeStorage"
      )
      fresh.clear()
      clearActiveStorage()
      bindSession(null)
      release()
      expect(await pending).toBeUndefined()
      expect(fresh.isUnlocked()).toBe(false)
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
    } finally {
      restore()
    }
  })

  it("a stale restore that fails never erases a newer cache, another tab's cache, or fresh pointers", async () => {
    // Newer commit in this tab: epoch moved, nothing is removed.
    {
      const { restore, fresh, inject, created, ceremony, storage } = await committed()
      try {
        let release!: () => void
        inject({
          derive: () => new Promise<string>((resolve) => (release = () => resolve("0xother"))),
        })
        const pending = fresh.getSecretKey()
        await flush()
        const other = new WebAlphaAuthService({
          storage,
          rpId: "localhost",
          ceremony,
          posture: () => "laptop",
        })
        const newer = await other.createPasskey("@bob")
        await fresh.commitSecret({
          secretKey: newer.secretKey,
          authProvider: fresh.providerFor({
            credentialId: newer.credentialId,
            pubkeyHex: newer.pubkey,
          }),
        })
        release()
        await pending
        expect(JSON.parse(localStorage.getItem("webwallet.msk")!).msk).toBe(
          newer.secretKey.toString(),
        )
        expect(created.secretKey.toString()).not.toBe(newer.secretKey.toString())
      } finally {
        restore()
      }
    }
    // Another tab replaced the cache: the tuple differs, nothing is removed.
    {
      const { restore, fresh, inject } = await committed()
      try {
        let release!: () => void
        inject({
          derive: () => new Promise<string>((resolve) => (release = () => resolve("0xother"))),
        })
        const pending = fresh.getSecretKey()
        await flush()
        const foreign = {
          v: 1,
          storageId: "theirs",
          credentialId: "cred-theirs",
          msk: Fr.random().toString(),
        }
        localStorage.setItem("webwallet.msk", JSON.stringify(foreign))
        release()
        await pending
        expect(JSON.parse(localStorage.getItem("webwallet.msk")!)).toEqual(foreign)
      } finally {
        restore()
      }
    }
    // Another tab wrote its pointers but not yet its cache: the pointers are left alone.
    {
      const { restore, fresh, inject } = await committed()
      try {
        let release!: () => void
        inject({
          derive: () => new Promise<string>((resolve) => (release = () => resolve("0xother"))),
        })
        const pending = fresh.getSecretKey()
        await flush()
        setActiveStorageId("theirs")
        setActiveCredentialId("cred-theirs")
        release()
        await pending
        expect(getActiveStorageId()).toBe("theirs")
        expect(getActiveCredentialId()).toBe("cred-theirs")
        expect(localStorage.getItem("webwallet.msk")).not.toBeNull()
      } finally {
        restore()
      }
    }
  })

  it("a tuple another tab committed before its storage event arrived is left alone", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      // This tab is bound to Alice; another tab has just entered Bob, pointers and cache together.
      const theirs = {
        v: 1 as const,
        storageId: "theirs",
        credentialId: "cred-theirs",
        msk: Fr.random().toString(),
      }
      setActiveStorageId(theirs.storageId)
      setActiveCredentialId(theirs.credentialId)
      writeCachedMsk(theirs)
      inject()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(readCachedMsk()).toEqual(theirs)
      expect(getActiveStorageId()).toBe("theirs")
      expect(getActiveCredentialId()).toBe("cred-theirs")
    } finally {
      restore()
    }
  })

  it.each([
    ["the cleanup runs first", 0],
    ["the commit runs first", 1],
  ])(
    "a failed restore's cleanup and a commit in either order end with the newer tuple whole (%s)",
    async (_name, order) => {
      const { restore, fresh, inject, ceremony, storage } = await committed()
      try {
        let release!: () => void
        inject({
          derive: () => new Promise<string>((resolve) => (release = () => resolve("0xother"))),
        })
        const pending = fresh.getSecretKey()
        await flush()
        const other = new WebAlphaAuthService({
          storage,
          rpId: "localhost",
          ceremony,
          posture: () => "laptop",
        })
        const newer = await other.createPasskey("@bob")
        await record(other, newer, `0x${"bb".repeat(32)}`)
        const commit = () =>
          other.commitSecret({ secretKey: newer.secretKey, authProvider: newer.authProvider })
        if (order === 0) {
          // The cleanup takes the lock and finds its own tuple: it goes, then the commit writes.
          release()
          await pending
          await commit()
        } else {
          // The commit is on disk before the proof lands: the cleanup re-reads under the lock,
          // sees a tuple that is not the one it read, and leaves it.
          await commit()
          release()
          await pending
        }
        expect(readCachedMsk()).toEqual({
          v: 1,
          storageId: getActiveStorageId(),
          credentialId: newer.credentialId,
          msk: newer.secretKey.toString(),
        })
        expect(getActiveCredentialId()).toBe(newer.credentialId)
      } finally {
        restore()
      }
    },
  )

  it.each([
    ["the sign-out runs first", 0],
    ["the commit runs first", 1],
  ])(
    "a sign-out elsewhere and a commit in either order leave a whole tuple or none (%s)",
    async (_name, order) => {
      const { restore, ceremony, storage } = await committed()
      try {
        const { withSessionLock } = await import("../src/platform/storage/activeStorage")
        const other = new WebAlphaAuthService({
          storage,
          rpId: "localhost",
          ceremony,
          posture: () => "laptop",
        })
        const newer = await other.createPasskey("@bob")
        await record(other, newer, `0x${"bb".repeat(32)}`)
        // What another tab's sign-out does to the store, under the same lock.
        const foreignSignOut = () => withSessionLock(async () => clearActiveStorage())
        const commit = () =>
          other.commitSecret({ secretKey: newer.secretKey, authProvider: newer.authProvider })
        if (order === 0) {
          await foreignSignOut()
          await commit()
          expect(readCachedMsk()?.credentialId).toBe(newer.credentialId)
          expect(getActiveCredentialId()).toBe(newer.credentialId)
        } else {
          await commit()
          await foreignSignOut()
          expect(readCachedMsk()).toBeNull()
          expect(getActiveStorageId()).toBeNull()
          expect(getActiveCredentialId()).toBeNull()
        }
      } finally {
        restore()
      }
    },
  )

  it("a cache with no session and no pointers goes; one beside another tab's pointers stays", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      const { bindSession } = await import("../src/platform/storage/activeStorage")
      // This tab never bound a session (a cold boot on a browser that only holds a stale blob).
      bindSession(null)
      setActiveStorageId("theirs")
      setActiveCredentialId("cred-theirs")
      inject()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(readCachedMsk()).not.toBeNull()
      // Pointers gone too: the orphaned blob is removed under the lock.
      localStorage.removeItem("webwallet.storageId")
      localStorage.removeItem("webwallet.credentialId")
      fresh.clear()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(readCachedMsk()).toBeNull()
    } finally {
      restore()
    }
  })

  it("another session's blob under this tab's own pointers goes alone; the session stays", async () => {
    const { restore, fresh, inject } = await committed()
    try {
      writeCachedMsk({
        v: 1,
        storageId: "theirs",
        credentialId: "cred-theirs",
        msk: Fr.random().toString(),
      })
      inject()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(readCachedMsk()).toBeNull()
      expect(getActiveStorageId()).not.toBeNull()
      expect(boundSession()).not.toBeNull()
    } finally {
      restore()
    }
  })

  it("lockOut() keeps a cache from restoring until the next commit", async () => {
    const { restore, created, fresh, inject } = await committed()
    try {
      inject()
      fresh.lockOut()
      expect(await fresh.getSecretKey()).toBeUndefined()
      expect(readCachedMsk()).not.toBeNull()
      await fresh.commitSecret({
        secretKey: created.secretKey,
        authProvider: fresh.providerFor({
          credentialId: created.credentialId,
          pubkeyHex: created.pubkey,
        }),
      })
      fresh.clear()
      expect((await fresh.getSecretKey())?.toString()).toBe(created.secretKey.toString())
    } finally {
      restore()
    }
  })

  it("clear() then a read restores while the cache exists; without the cache it stays locked", async () => {
    const { restore, service, created } = await committed()
    try {
      service.setAddressDeriver(deriveFor(created.secretKey, ADDR))
      service.setAccountReader(async () => ({
        kind: "webauthn",
        credentialId: created.credentialId,
        pubkey: created.pubkey,
        address: ADDR,
      }))
      service.clear()
      expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
      const { clearCachedMsk } = await import("../src/platform/storage/activeStorage")
      clearCachedMsk()
      service.clear()
      expect(await service.getSecretKey()).toBeUndefined()
    } finally {
      restore()
    }
  })

  it("a signature after a restore signs for real and reads no PRF", async () => {
    const { restore, fresh, inject, ceremony } = await committed()
    try {
      inject()
      const provider = (await fresh.getAuthProvider())!
      const before = ceremony.assertRequests.length
      await provider.createAuthWit(Fr.random())
      const request = ceremony.assertRequests[before]!
      expect(request.prfFirstSalt).toBeUndefined()
      expect(request.prfSecondSalt).toBeUndefined()
    } finally {
      restore()
    }
  })

  it("a blocked localStorage leaves the session unlocked in memory, bound to the new key", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: () => {
        throw new Error("QuotaExceededError")
      },
    })
    try {
      const { service } = laptop()
      const created = await service.createPasskey("@alice")
      await expect(
        service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider }),
      ).resolves.toBeUndefined()
      expect(service.isUnlocked()).toBe(true)
      expect(boundSession()).toEqual({
        storageId: await storageIdFromSecret(new Uint8Array(created.secretKey.toBuffer())),
        credentialId: created.credentialId,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a write that fails half-way leaves no tuple behind, and the tab bound to the new key", async () => {
    const map = new Map<string, string>()
    let refuse = false
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (refuse && k === "webwallet.credentialId") throw new Error("QuotaExceededError")
        map.set(k, v)
      },
      removeItem: (k: string) => void map.delete(k),
    })
    try {
      const { service } = laptop()
      const a = await service.createPasskey("@alice")
      await record(service, a, "0xa")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      refuse = true
      const b = await service.createPasskey("@bob")
      await service.commitSecret({ secretKey: b.secretKey, authProvider: b.authProvider })
      expect(service.isUnlocked()).toBe(true)
      expect(boundSession()?.credentialId).toBe(b.credentialId)
      expect(getActiveStorageId()).toBeNull()
      expect(getActiveCredentialId()).toBeNull()
      expect(readCachedMsk()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a demo commit without a passkey caches nothing and drops a passkey session's cache", async () => {
    const restore = stubLocalStorage()
    try {
      const { EcdsaK256AlphaAuthProvider } = await import("@obsidion/sdk")
      const { service } = laptop()
      const created = await service.createPasskey("@alice")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      expect(localStorage.getItem("webwallet.msk")).not.toBeNull()
      await service.commitSecret({
        secretKey: Fr.random(),
        authProvider: new EcdsaK256AlphaAuthProvider(Buffer.alloc(32, 7)),
      })
      expect(service.isUnlocked()).toBe(true)
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
      expect(getActiveStorageId()).not.toBeNull()
      expect(getActiveCredentialId()).toBeNull()
    } finally {
      restore()
    }
  })
})

describe("WebAlphaAuthService ceremony-free sources", () => {
  const ADDR = `0x${"aa".repeat(32)}`
  const material = (over: Partial<HandoffMaterial> = {}): HandoffMaterial => ({
    v: 1,
    derivedAt: Date.now(),
    rpId: "localhost",
    credentialId: "cred-camp",
    pubkeyHex: `0x${"ab".repeat(64)}`,
    candidates: { first: Fr.random().toString(), second: Fr.random().toString() },
    ...over,
  })

  it("hand-off material on a fresh browser: both candidates, a provider for its passkey, no ceremony", async () => {
    const { service, ceremony } = laptop()
    const m = material()
    const recovered = await service.recoverFromHandoffMaterial(m)
    expect(ceremony.assertRequests).toHaveLength(0)
    expect(recovered.credentialId).toBe("cred-camp")
    expect(recovered.pubkey).toBe("ab".repeat(64))
    expect(recovered.candidates.first?.toString()).toBe(m.candidates.first)
    expect(recovered.candidates.second?.toString()).toBe(m.candidates.second)
    expect(recovered.expectedAddress).toBeUndefined()
    expect(recovered.preferredSlot).toBe("first")
    expect(recovered.hasPersistedSlot).toBe(false)
    expect(recovered.candidateSource).toBe("webauthn")
    const [x, y] = await recovered.authProvider.getPubkeys()
    expect(Buffer.concat([x, y]).toString("hex")).toBe("ab".repeat(64))
  })

  it("hand-off material for a passkey this browser recorded anchors on that record", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = laptop()
      await service.recordRecoveryMetadata({
        credentialId: "cred-camp",
        l2Address: ADDR,
        pubkey: "ab".repeat(64),
        prfSlot: "second",
        isMskRoot: true,
      })
      const recovered = await service.recoverFromHandoffMaterial(material())
      expect(recovered.expectedAddress).toBe(ADDR)
      expect(recovered.preferredSlot).toBe("second")
    } finally {
      restore()
    }
  })

  it("hand-off material naming another key than this browser's record is a rotated-credential refusal", async () => {
    const { service } = laptop()
    await service.recordRecoveryMetadata({
      credentialId: "cred-camp",
      l2Address: ADDR,
      pubkey: "cd".repeat(64),
      isMskRoot: true,
    })
    await expect(service.recoverFromHandoffMaterial(material())).rejects.toMatchObject({
      name: "RotatedCredentialError",
    })
  })

  it.each([
    ["not hex", "0xnope"],
    ["above the field modulus", `0x${"ff".repeat(32)}`],
  ])("hand-off material with no usable candidate (%s) is refused", async (_name, first) => {
    const { service } = laptop()
    await expect(
      service.recoverFromHandoffMaterial(material({ candidates: { first } })),
    ).rejects.toMatchObject({ name: "NoPrfError" })
  })

  it("the cache source is the held key under its record's slot and address, and nothing when locked", async () => {
    const restore = stubLocalStorage()
    try {
      const { service, ceremony } = laptop()
      expect(await service.recoverFromCache()).toBeUndefined()
      const created = await service.createPasskey("@alice")
      await record(service, created, ADDR)
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      const before = ceremony.assertRequests.length
      const cached = await service.recoverFromCache()
      expect(cached?.credentialId).toBe(created.credentialId)
      expect(cached?.expectedAddress).toBe(ADDR)
      expect(cached?.candidates[created.prfSlot!]?.toString()).toBe(created.secretKey.toString())
      expect(cached?.authProvider).toBe(created.authProvider)
      expect(ceremony.assertRequests).toHaveLength(before)
      service.clear()
      const { clearCachedMsk } = await import("../src/platform/storage/activeStorage")
      clearCachedMsk()
      expect(await service.recoverFromCache()).toBeUndefined()
    } finally {
      restore()
    }
  })

  it("the cache source needs a record for the bound passkey", async () => {
    const restore = stubLocalStorage()
    try {
      const { service } = laptop()
      const created = await service.createPasskey("@alice")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      expect(await service.recoverFromCache()).toBeUndefined()
    } finally {
      restore()
    }
  })
})
