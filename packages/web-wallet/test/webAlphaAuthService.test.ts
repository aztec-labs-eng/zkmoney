import { Fr } from "@aztec/aztec.js/fields"
// @vitest-environment node
import { computeIntentsOnlySignatureHash, deriveMskFromPrfOutput } from "@obsidion/sdk"
import { provingProgress } from "@obsidion/proving-progress"
import { describe, expect, it, vi } from "vitest"
import type { DevicePosture, PasskeyCeremony } from "@obsidion/passkey-web"
import { WebAlphaAuthService, isUnsettled } from "../src/platform/auth/WebAlphaAuthService"
import type { HandoffMaterial } from "../src/platform/storage/handoffMaterial"
import {
  clearActiveStorage,
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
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

/** `refuse` names the keys this store rejects writes for; everything else behaves normally. */
const stubLocalStorage = (refuse: () => readonly string[] = () => []) => {
  const map = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (refuse().includes(k)) throw new Error("QuotaExceededError")
      map.set(k, v)
    },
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
    transports: created.transports,
  })
}

describe("WebAlphaAuthService transports", () => {
  it("a recorded credential is asked for over the transports its creation named", async () => {
    const { service, ceremony } = laptop({ transports: ["hybrid", "internal"] })
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    await service.recoverPasskey(created.credentialId)
    // The device's own is dropped: a laptop cannot use the copy synced to it.
    expect(ceremony.assertRequests.at(-1)!.transports).toEqual(["hybrid"])
  })

  it("a credential this browser never recorded is asked for over the cross-device routes", async () => {
    const { service, ceremony } = laptop({ transports: ["hybrid", "internal"] })
    const created = await service.createPasskey("@alice")
    await service.recoverPasskey(created.credentialId)
    // The key-reading assertion. Never none: an empty list is what lets the browser hand the
    // ceremony to the copy synced to this computer, which the route rule then refuses.
    expect(ceremony.assertRequests[0]!.transports).toContain("hybrid")
    expect(ceremony.assertRequests[0]!.transports).not.toContain("internal")
    // The pubkey-recovery assertion that follows is left unsteered on purpose.
    expect(ceremony.assertRequests.at(-1)!.transports).toBeUndefined()
  })
})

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
    // No hint: the browser's own sheet offers the phone and the security key alike.
    expect(request.hints).toBeUndefined()
    expect(request.prfFirstSalt).toBeDefined()
    expect(request.prfSecondSalt).toBeDefined()
  })

  it("laptop: sends the route the user picked, so the browser opens on that device", async () => {
    const { service, ceremony } = laptop()
    service.useLaptopRoute(["security-key"])
    await service.createPasskey("@alice")
    expect(ceremony.creates[0]!.hints).toEqual(["security-key"])
  })

  it("phone: a picked route changes nothing — a phone's own two classes are fixed", async () => {
    const { service, ceremony } = phone()
    service.useLaptopRoute(["security-key"])
    const result = await service.createPasskey("@alice")
    expect(ceremony.creates[0]!.hints).toEqual(["client-device", "security-key"])
    expect(ceremony.creates[0]!.authenticatorAttachment).toBeUndefined()
    expect(result.prfSlot).toBe("second")
  })

  it("phone: uses its own passkey and binds the account to slot second", async () => {
    const { service, ceremony } = phone()
    const result = await service.createPasskey("@alice")
    expect(result.secretKey.toString()).toBe(msk(ceremony.prfFor(result.credentialId, "second")))
    expect(result.prfSlot).toBe("second")
    const request = ceremony.creates[0]!
    // No class demanded, so the sheet may offer a security key alongside the phone's own passkey.
    expect(request.authenticatorAttachment).toBeUndefined()
    expect(request.hints).toEqual(["client-device", "security-key"])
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

  it("a chained assertion carrying signed extension bytes is not reused for the setup witness", async () => {
    const { service, ceremony } = laptop({ prfAtCreate: false, extensionBytes: 10 })
    const result = await service.createPasskey("@alice")
    expect(ceremony.assertRequests).toHaveLength(1)
    // The held assertion signed more than the witness carries, so setup asks for a fresh one that
    // sends no salts — and therefore carries nothing past the header.
    await result.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
    expect(ceremony.assertRequests).toHaveLength(2)
    const fresh = ceremony.assertRequests[1]!
    expect(fresh.prfFirstSalt).toBeUndefined()
    expect(fresh.prfSecondSalt).toBeUndefined()
  })

  it("an incompatible held assertion is spent once: the next witness does not re-examine it", async () => {
    const { service, ceremony } = laptop({ prfAtCreate: false, extensionBytes: 10 })
    const result = await service.createPasskey("@alice")
    const hash = await computeIntentsOnlySignatureHash([])
    await result.authProvider.createAuthWit(hash)
    await result.authProvider.createAuthWit(hash)
    // One assertion for the chain, then one per witness — never a re-run of the discarded one.
    expect(ceremony.assertRequests).toHaveLength(3)
  })

  it("refuses to serialize a signature the witness cannot carry, rather than truncating it", async () => {
    // Every assertion this authenticator gives back carries extension bytes, so no fresh one can
    // rescue the witness either. A truncated witness would fail on chain with nothing to explain it.
    const { service } = laptop({ extensionBytes: 10, extensionsAlways: true })
    const result = await service.createPasskey("@alice")
    await expect(
      result.authProvider.createAuthWit(await computeIntentsOnlySignatureHash([])),
    ).rejects.toThrow(/witness carries/)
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
    expect(request.hints).toEqual(["hybrid", "security-key"])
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

  it("refuses a device-bound passkey at recovery on the device that holds it", async () => {
    const { service, ceremony } = phone()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    ceremony.opts.backupEligible = false
    await expect(service.recoverPasskey(created.credentialId)).rejects.toMatchObject({
      name: "DeviceBoundPasskeyError",
    })
  })

  it("creates and opens a wallet on a key that reports no backup from the first ceremony", async () => {
    // A real key reports no backup at creation too, and usually returns its key material only on
    // the chained assertion; both are set here so the whole path runs as it would in the field.
    const { service } = laptop({
      manager: "security-key",
      transports: ["usb"],
      backupEligible: false,
      prfAtCreate: false,
    })
    const restore = stubLocalStorage()
    try {
      const created = await service.createPasskey("@alice")
      expect(created.prfSlot).toBe("first")
      await record(service, created, "0xabc")
      const recovered = await service.recoverPasskey(created.credentialId)
      expect(recovered.candidates.first?.toString()).toBe(created.secretKey.toString())

      // "Opens" has to mean the anchored unlock commits it, not just that candidates came back.
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      await service.unlock(deriveFor(created.secretKey, "0xabc"))
      expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
    } finally {
      restore()
    }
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

describe("WebAlphaAuthService.beginRecovery", () => {
  const setupHash = () => computeIntentsOnlySignatureHash([])
  const setupChallenge = async () => (await setupHash()).toBuffer()
  const signedSetup = async (request: { challenge: Uint8Array }) =>
    Buffer.from(request.challenge).equals(await setupChallenge())

  /** A browser with no record, over the same authenticator the passkey was created on. */
  async function freshBrowser(opts: FakeCeremonyOptions = {}) {
    const { service, ceremony } = laptop(opts)
    const created = await service.createPasskey("@alice")
    const fresh = new WebAlphaAuthService({
      storage: new MemoryStorage(),
      rpId: "localhost",
      ceremony,
      posture: () => "laptop",
    })
    ceremony.assertRequests = []
    ceremony.asserts = []
    return { fresh, ceremony, created }
  }

  it("fresh browser: one assertion over a one-time challenge, both keys and both master keys", async () => {
    const { fresh, ceremony, created } = await freshBrowser()
    const begun = await fresh.beginRecovery()
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(await signedSetup(ceremony.assertRequests[0]!)).toBe(false)
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    expect(begun.pubkeyCandidates).toContain(created.pubkey)
    expect(begun.pubkeyCandidates).toHaveLength(2)
    expect(begun.credentialId).toBe(created.credentialId)
    expect(begun.candidates.first?.toString()).toBe(created.secretKey.toString())
    expect(begun.candidates.second).toBeDefined()
    expect(begun.expectedAddress).toBeUndefined()
    expect(begun.preferredSlot).toBe("first")
  })

  it("settle(key): no further assertion, and the setup message is signed fresh", async () => {
    const { fresh, ceremony, created } = await freshBrowser()
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const settled = await begun.settle(created.pubkey)
    expect(settled.pubkey).toBe(created.pubkey)
    expect(ceremony.assertRequests).toHaveLength(1)
    await settled.authProvider.createAuthWit(await setupHash())
    expect(ceremony.assertRequests).toHaveLength(2)
    expect(await signedSetup(ceremony.assertRequests[1]!)).toBe(true)
  })

  it("settle(): a second assertion over the setup message, then held for the first batch", async () => {
    const { fresh, ceremony, created } = await freshBrowser()
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const settled = await begun.settle()
    expect(settled.pubkey).toBe(created.pubkey)
    expect(ceremony.assertRequests).toHaveLength(2)
    const second = ceremony.assertRequests[1]!
    expect(second.credentialIds).toEqual([created.credentialId])
    expect(second.prfFirstSalt).toBeUndefined()
    expect(second.prfSecondSalt).toBeUndefined()
    expect(await signedSetup(second)).toBe(true)
    await settled.authProvider.createAuthWit(await setupHash())
    expect(ceremony.assertRequests).toHaveLength(2)
  })

  it("beginRecovery hands the attempt to its assertion, and a cancelled one asks nothing", async () => {
    const { fresh, ceremony } = await freshBrowser()
    const live = new AbortController()
    await fresh.beginRecovery({ discover: true, signal: live.signal })
    expect(ceremony.assertRequests[0]!.signal).toBe(live.signal)

    const cancelled = new AbortController()
    cancelled.abort()
    await expect(fresh.beginRecovery({ signal: cancelled.signal })).rejects.toThrow(/abort/i)
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("settle() hands the attempt to the second assertion, and a cancelled one asks nothing", async () => {
    const { fresh, ceremony } = await freshBrowser()
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const live = new AbortController()
    await begun.settle(undefined, live.signal)
    expect(ceremony.assertRequests[1]!.signal).toBe(live.signal)

    const cancelled = new AbortController()
    cancelled.abort()
    await expect(begun.settle(undefined, cancelled.signal)).rejects.toThrow(/abort/i)
    expect(ceremony.assertRequests).toHaveLength(2)
  })

  it("settle(key) refuses a key the signature does not recover to, without a prompt", async () => {
    const { fresh, ceremony } = await freshBrowser()
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const other = await laptop().service.createPasskey("@bob")
    await expect(begun.settle(other.pubkey)).rejects.toThrow(/not a candidate/)
    expect(ceremony.assertRequests).toHaveLength(1)
  })

  it("a wrong candidate never signs, even for an authenticator that repeats signatures", async () => {
    const { fresh, ceremony, created } = await freshBrowser({ stableAuthenticator: true })
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const wrong = begun.pubkeyCandidates.find((k) => k !== created.pubkey)!
    const settled = await begun.settle(wrong)
    expect(settled.pubkey).toBe(wrong)
    for (let i = 0; i < 2; i++) {
      await expect(settled.authProvider.createAuthWit(await setupHash())).rejects.toMatchObject({
        name: "SignerKeyMismatchError",
      })
    }
    // Each attempt asked the passkey and got the same signature back; neither passed the check.
    expect(ceremony.assertRequests).toHaveLength(3)
  })

  it("a wrong recorded key is refused after a reload too, when the held signature repeats", async () => {
    const { fresh, ceremony, created } = await freshBrowser({ stableAuthenticator: true })
    const begun = await fresh.beginRecovery()
    if (!isUnsettled(begun)) throw new Error("expected an unsettled recovery")
    const wrong = begun.pubkeyCandidates.find((k) => k !== created.pubkey)!
    await fresh.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: wrong,
      prfSlot: "first",
      isMskRoot: true,
    })
    fresh.clear()
    ceremony.assertRequests = []

    const recovered = await fresh.recoverPasskey(created.credentialId)
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(await signedSetup(ceremony.assertRequests[0]!)).toBe(true)
    // The held signature is refused without a prompt, so no signing events fire.
    const events: string[] = []
    const onEvent = () => void events.push("signing")
    provingProgress.on("signing-start", onEvent)
    provingProgress.on("signing-end", onEvent)
    try {
      await expect(recovered.authProvider.createAuthWit(await setupHash())).rejects.toMatchObject({
        name: "SignerKeyMismatchError",
      })
    } finally {
      provingProgress.off("signing-start", onEvent)
      provingProgress.off("signing-end", onEvent)
    }
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(events).toEqual([])
  })

  it("a record known before asserting settles at once over the setup message", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    ceremony.assertRequests = []
    const begun = await service.beginRecovery(created.credentialId)
    expect(isUnsettled(begun)).toBe(false)
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(await signedSetup(ceremony.assertRequests[0]!)).toBe(true)
  })

  it("the chooser returning a recorded credential settles from the record, with nothing held", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    ceremony.assertRequests = []
    const begun = await service.beginRecovery({ discover: true })
    expect(isUnsettled(begun)).toBe(false)
    expect(ceremony.assertRequests).toHaveLength(1)
    expect(await signedSetup(ceremony.assertRequests[0]!)).toBe(false)
    if (isUnsettled(begun)) throw new Error("unreachable")
    expect(begun.pubkey).toBe(created.pubkey)
    await begun.authProvider.createAuthWit(await setupHash())
    expect(ceremony.assertRequests).toHaveLength(2)
  })

  it("the recorded passkey asked for, another answering: refused before anything is held", async () => {
    const { service, ceremony } = laptop()
    const created = await service.createPasskey("@alice")
    await record(service, created, "0xabc")
    service.clear()
    const other = await ceremony.create({
      rpId: "localhost",
      rpName: "test",
      userName: "@bob",
      prfFirstSalt: new Uint8Array(32),
    })
    const answer = ceremony.assert.bind(ceremony)
    ceremony.assert = (request) => answer({ ...request, credentialIds: [other.credentialId] })
    await expect(service.beginRecovery(created.credentialId)).rejects.toThrow(
      /not the one this browser asked for/,
    )
  })

  it("a rotated credential is refused before anything unsettled exists", async () => {
    const { service, created } = await (async () => {
      const l = laptop()
      const c = await l.service.createPasskey("@alice")
      return { ...l, created: c }
    })()
    await service.recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: "0xabc",
      pubkey: created.pubkey,
      isMskRoot: false,
    })
    await expect(service.beginRecovery(created.credentialId)).rejects.toMatchObject({
      name: "RotatedCredentialError",
    })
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

  it("a passkey that cannot be backed up and matches no record opens nothing", async () => {
    const restore = stubLocalStorage()
    try {
      // At sign-in another device's answer is exempt from the backup gate, so the anchor is the
      // only thing standing between it and a committed key. It has to be enough.
      const { service, ceremony } = laptop()
      const created = await service.createPasskey("@alice")
      await record(service, created, "0xacct")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      service.clear()
      ceremony.opts.backupEligible = false
      await expect(service.unlock(async () => "0xnever")).rejects.toThrow(/does not match/)
      expect(await service.getSecretKey()).toBeUndefined()
      expect(service.isUnlocked()).toBe(false)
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

  it("adoptKnownPasskey refuses a device-bound passkey on the device that holds it", async () => {
    const { service, ceremony } = phone()
    const created = await service.createPasskey("@alice")
    ceremony.opts.backupEligible = false
    await expect(
      service.adoptKnownPasskey({ credentialId: created.credentialId, pubkeyHex: created.pubkey }),
    ).rejects.toMatchObject({ name: "DeviceBoundPasskeyError" })
  })

  it("adoptKnownPasskey accepts a security key, which reports no backup", async () => {
    const { service } = laptop({
      manager: "security-key",
      transports: ["usb"],
      backupEligible: false,
    })
    const created = await service.createPasskey("@alice")
    const adopted = await service.adoptKnownPasskey({
      credentialId: created.credentialId,
      pubkeyHex: created.pubkey,
    })
    expect(adopted.candidates.first?.toString()).toBe(created.secretKey.toString())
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

  /** Pause a restore at address derivation so a commit or sign-out can land first. */
  function hangDerive(answer: (msk: Fr) => string = () => ADDR) {
    let release!: () => void
    let started!: () => void
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    return {
      ready,
      derive: (msk: Fr) =>
        new Promise<string>((resolve) => {
          release = () => resolve(answer(msk))
          started()
        }),
      release: () => release(),
    }
  }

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
        disturb()
        const session = { storageId: getActiveStorageId()!, credentialId: getActiveCredentialId() }
        inject()
        expect(await fresh.getSecretKey()).toBeUndefined()
        expect(localStorage.getItem("webwallet.msk")).toBeNull()
        expect(getActiveStorageId()).toBe(session.storageId)
        expect(getActiveCredentialId()).toBe(session.credentialId)
      } finally {
        restore()
      }
    },
  )

  it("no record, a record without an address, or a rotated record: dropped and locked", async () => {
    for (const shape of ["missing", "no-address", "rotated", "wrong-rp"] as const) {
      const { restore, fresh, inject, storage, created } = await committed()
      try {
        const { WebPasskeyIdentityMap } = await import("../src/platform/auth/WebPasskeyIdentityMap")
        const map = new WebPasskeyIdentityMap(storage, "localhost")
        if (shape === "missing") await map.clear()
        if (shape === "wrong-rp") {
          await new WebPasskeyIdentityMap(storage, "auth.zk.money").upsert({
            credentialId: created.credentialId,
            l2Address: ADDR,
            pubkey: created.pubkey,
            isMskRoot: true,
          })
        }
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
      const hung = hangDerive((msk) => (msk.equals(created.secretKey) ? ADDR : "0xother"))
      inject({ derive: hung.derive })
      const pending = fresh.getSecretKey()
      await hung.ready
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
      hung.release()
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
      const hung = hangDerive()
      inject({ derive: hung.derive })
      const pending = fresh.getSecretKey()
      await hung.ready
      fresh.clear()
      clearActiveStorage()
      hung.release()
      expect(await pending).toBeUndefined()
      expect(fresh.isUnlocked()).toBe(false)
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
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

  it("a store that refuses the pointers fails the commit rather than half-doing it", async () => {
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
      // Two dozen bytes refused means the store is refusing everything. The caller hears about it
      // instead of being handed a session with nowhere to write.
      await expect(
        service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider }),
      ).rejects.toThrow()
      expect(service.isUnlocked()).toBe(false)
      expect(getActiveStorageId()).toBeNull()
      expect(getActiveCredentialId()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a pointer write refused halfway puts the previous session's pointers back", async () => {
    let refused: readonly string[] = []
    const restore = stubLocalStorage(() => refused)
    try {
      const { service } = laptop()
      const first = await service.createPasskey("@alice")
      await record(service, first, ADDR)
      await service.commitSecret({
        secretKey: first.secretKey,
        authProvider: first.authProvider,
      })
      const held = { id: getActiveStorageId(), cred: getActiveCredentialId() }

      // The namespace write lands, the credential write does not: the pair must not be left split
      // across two accounts, which would run this key against the other one's records.
      const second = await service.createPasskey("@bob")
      refused = ["webwallet.credentialId"]
      await expect(
        service.commitSecret({
          secretKey: second.secretKey,
          authProvider: second.authProvider,
        }),
      ).rejects.toThrow()
      refused = []

      expect(getActiveStorageId()).toBe(held.id)
      expect(getActiveCredentialId()).toBe(held.cred)
      expect(readCachedMsk()).toMatchObject({ storageId: held.id, credentialId: held.cred })
      // The session that was there is still the one this tab holds.
      expect((await service.getSecretKey())?.toString()).toBe(first.secretKey.toString())
    } finally {
      restore()
    }
  })

  it("a refused key cache keeps the namespace, and the reload asks for the passkey", async () => {
    const map = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (k === "webwallet.msk") throw new Error("QuotaExceededError")
        map.set(k, v)
      },
      removeItem: (k: string) => void map.delete(k),
    })
    try {
      const { service } = laptop()
      const created = await service.createPasskey("@alice")
      await service.commitSecret({
        secretKey: created.secretKey,
        authProvider: created.authProvider,
      })
      // The session is usable here and coherent on disk: this account's namespace and credential,
      // no key — which is what an ordinary locked session looks like.
      expect(service.isUnlocked()).toBe(true)
      expect(getActiveStorageId()).not.toBeNull()
      expect(getActiveCredentialId()).toBe(created.credentialId)
      expect(readCachedMsk()).toBeNull()
      expect(service.keyCached()).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a refused key cache leaves no earlier session's key readable", async () => {
    const map = new Map<string, string>()
    let refuse = false
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (refuse && k === "webwallet.msk") throw new Error("QuotaExceededError")
        map.set(k, v)
      },
      removeItem: (k: string) => void map.delete(k),
    })
    try {
      const { service } = laptop()
      const a = await service.createPasskey("@alice")
      await service.commitSecret({ secretKey: a.secretKey, authProvider: a.authProvider })
      expect(readCachedMsk()).not.toBeNull()
      refuse = true
      const b = await service.createPasskey("@bob")
      await service.commitSecret({ secretKey: b.secretKey, authProvider: b.authProvider })
      // Alice's key belongs to nobody now that the tab holds Bob's session.
      expect(readCachedMsk()).toBeNull()
      expect(getActiveCredentialId()).toBe(b.credentialId)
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

describe("the wallet's own checks around the shared ceremony sequence", () => {
  it("laptop: a locally answered second assertion in public-key recovery is accepted", async () => {
    const inner = new FakePasskeyCeremony({ route: "cross-device" })
    let asserts = 0
    const ceremony: PasskeyCeremony = {
      create: (request) => inner.create(request),
      assert: async (request) => {
        const result = await inner.assert(request)
        return ++asserts === 2 ? { ...result, authenticatorAttachment: "platform" } : result
      },
    }
    const options = { rpId: "localhost", ceremony, posture: () => "laptop" as const }
    const creator = new WebAlphaAuthService({ storage: new MemoryStorage(), ...options })
    const created = await creator.createPasskey("@alice")
    // A fresh browser holds no record, so recovery takes the second, salt-free assertion. The
    // device that answers it is not the account's business: a laptop holding a synced copy signs
    // on the spot rather than being sent back to the phone for a signature over a random challenge.
    const fresh = new WebAlphaAuthService({ storage: new MemoryStorage(), ...options })
    const recovered = await fresh.recoverPasskey(created.credentialId)
    expect(recovered.pubkey).toBe(created.pubkey)
    expect(asserts).toBe(2)
    // The first assertion reads both salts and takes the route steering; the second only signs.
    expect(inner.assertRequests[0]!.prfSecondSalt).toBeDefined()
    expect(inner.assertRequests[1]!.prfFirstSalt).toBeUndefined()
    expect(inner.assertRequests[1]!.prfSecondSalt).toBeUndefined()
    expect(inner.assertRequests[1]!.hints).toBeUndefined()
    expect(inner.assertRequests[1]!.transports).toBeUndefined()
    expect(inner.assertRequests[1]!.credentialIds).toEqual([created.credentialId])
  })

  it("a rotated credential is refused before the gates, on recovery and on adoption", async () => {
    // Another device's answer is exempt from the backup gate, so the gate this ordering has to
    // beat is the unreadable-flag one.
    for (const gap of [{ prfAtAssert: false }, { backupEligible: "unknown" as const }]) {
      const { service, ceremony } = laptop()
      const created = await service.createPasskey("@alice")
      await service.recordRecoveryMetadata({
        credentialId: created.credentialId,
        l2Address: `0x${"aa".repeat(32)}`,
        pubkey: created.pubkey,
        prfSlot: created.prfSlot,
        isMskRoot: false,
      })
      Object.assign(ceremony.opts, gap)
      await expect(service.recoverPasskey(created.credentialId)).rejects.toMatchObject({
        name: "RotatedCredentialError",
      })
      await expect(
        service.adoptKnownPasskey({
          credentialId: created.credentialId,
          pubkeyHex: created.pubkey,
        }),
      ).rejects.toMatchObject({ name: "RotatedCredentialError" })
    }
  })
})
