// @vitest-environment node
/**
 * The pinned sign-in behind "find my passkey by tag": `enterWithPasskey` under a credential hint,
 * over the real auth service and the fake authenticator. One assertion pinned to the hinted
 * credential, the same anchors as an open sign-in, a cancel that stops every write wherever it
 * lands, and an `unknown` the glue can tell apart. Plus the lookup glue over the L1 reader.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { WebPasskeyIdentityMap } from "../src/platform/auth/WebPasskeyIdentityMap"
import {
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
} from "../src/platform/storage/activeStorage"
import { withWebLock } from "../src/platform/storage/webLock"
import { isGateCancelled } from "../src/features/identity/ceremonyGate"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"

const h = vi.hoisted(() => ({
  service: undefined as unknown,
  addWebauthnAccount: vi.fn(),
  readNameOf: vi.fn(),
  readAuthKeys: vi.fn(),
  getCode: vi.fn(),
  awaitHandoffMaterial: vi.fn(),
  resolveTagForCommit: vi.fn(),
  storageIdFromSecret: vi.fn(),
}))

vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => h.service }))
const identityReader = {
  predictAccountAddress: async () => `0x${"33".repeat(20)}`,
  readNameOf: (...args: unknown[]) => h.readNameOf(...(args as [])),
  readAccountMetadataRegistry: async () => `0x${"23".repeat(20)}`,
  readUserRecord: async () => ({ l2Address: ADDR, rollupVersion: 1n }),
  readNamePortalRegistry: async () => `0x${"22".repeat(20)}`,
  readFactoryImplementation: async () => `0x${"11".repeat(19)}dd`,
}
vi.mock("../src/features/onboarding/oxideGenerations", () => ({
  loadOxideGenerations: async () => ({
    reader: identityReader,
    registry: `0x${"22".repeat(20)}`,
    rollupVersion: "1",
    catalog: [
      {
        fpcAddress: `0x${"0b".repeat(32)}`,
        accountFactory: `0x${"11".repeat(20)}`,
        implementation: `0x${"11".repeat(19)}dd`,
        namePortal: `0x${"11".repeat(19)}ee`,
        rollupVersion: "1",
      },
    ],
  }),
  generationFactories: () => [`0x${"11".repeat(20)}`],
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ rpId: "localhost" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({
    accountFactory: `0x${"11".repeat(20)}`,
    registry: `0x${"22".repeat(20)}`,
    ensDomain: "zkmoney.eth",
  }),
  requireTupleField: (tuple: Record<string, string>, key: string) => tuple[key],
  l1PublicClient: () => ({}),
}))
vi.mock("../src/features/contacts/registryResolution", () => ({
  resolveTagForCommit: h.resolveTagForCommit,
}))
vi.mock("../src/platform/storage/handoffMaterial", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/storage/handoffMaterial")>()),
  awaitHandoffMaterial: h.awaitHandoffMaterial,
}))
vi.mock("../src/platform/storage/activeStorage", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/platform/storage/activeStorage")>()
  h.storageIdFromSecret.mockImplementation(original.storageIdFromSecret)
  return { ...original, storageIdFromSecret: h.storageIdFromSecret }
})
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  AccountStorage: { get: () => ({ addWebauthnAccount: h.addWebauthnAccount }) },
  createOxideL1Reader: () => ({
    predictAccountAddress: async () => `0x${"33".repeat(20)}`,
    readNameOf: h.readNameOf,

    readAuthKeys: h.readAuthKeys,
    getCode: h.getCode,
  }),
}))

const { enterWithPasskey, PasskeyMismatchError } = await import(
  "../src/features/onboarding/oxideOnboarding"
)
const { diagnoseUnknown, lookupPasskeyByTag } = await import(
  "../src/features/onboarding/findPasskeyByTag"
)
const { composeWireNameHash, credentialIdToMetadata } = await import("@obsidion/front-core")

const ADDR = `0x${"aa".repeat(32)}`
const OTHER = `0x${"bb".repeat(32)}`
const ELSEWHERE = `0x${"cc".repeat(32)}`
const config = { rpId: "localhost" } as never
const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
const anchoring: CandidateProbe = async (_msk, address) =>
  address === ADDR ? "anchored" : "absent"
const registry: AnchorTier[] = [{ name: "registry", probes: [anchoring] }]
const nameOf = (tag: string) => composeWireNameHash(tag, "zkmoney.eth")

type Created = Awaited<ReturnType<WebAlphaAuthService["createPasskey"]>>
const hint = (created: Created) => ({
  credentialId: created.credentialId,
  pubkeyHex: created.pubkey,
})

/** A wallet whose address derivation recognises exactly `secret`. */
function walletFor(secret: Fr, over: Record<string, unknown> = {}) {
  return {
    deriveAccountAddress: async (msk: Fr) => ({
      toString: () => (msk.equals(secret) ? ADDR : OTHER),
    }),
    createObsidionAccount: vi.fn(async () => account),
    ...over,
  } as never
}

/** A phone answering with its own passkey; the service under test is the one `getAuthService` hands out. */
function phone() {
  const ceremony = new FakePasskeyCeremony({ route: "local" })
  const storage = new MemoryStorage()
  const service = new WebAlphaAuthService({
    storage,
    rpId: "localhost",
    ceremony,
    posture: () => "phone",
  })
  h.service = service
  const map = new WebPasskeyIdentityMap(storage, "localhost")
  return { service, ceremony, storage, map }
}

async function record(service: WebAlphaAuthService, created: Created, l2Address: string) {
  await service.recordRecoveryMetadata({
    credentialId: created.credentialId,
    l2Address,
    pubkey: created.pubkey,
    prfSlot: created.prfSlot,
    isMskRoot: true,
  })
}

/** A session entered with `created`: its record, the committed key, the pointers and the cache. */
async function committed(service: WebAlphaAuthService, created: Created) {
  await record(service, created, ADDR)
  await service.commitSecret({ secretKey: created.secretKey, authProvider: created.authProvider })
}

/** The tag this browser remembers for a credential, as `usertagFor` reads it from local storage. */
function remember(created: Created, usertag: string) {
  localStorage.setItem(
    "obsidion.obsidion_web_passkey_identity_map",
    JSON.stringify({
      version: 1,
      entries: {
        [created.credentialId]: {
          credentialId: created.credentialId,
          rpId: "localhost",
          l2Address: ADDR,
          pubkey: created.pubkey,
          isMskRoot: true,
          createdAt: 1,
          usertag,
        },
      },
    }),
  )
}

/** A gate that starts one attempt, as the real hook does on a phone. */
function gateFor() {
  const controller = new AbortController()
  const gate = vi.fn(async () => ({ signal: controller.signal, reach: "unknown" as const }))
  return { gate, controller }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
async function until(done: () => boolean) {
  while (!done()) await tick()
}

const nothingAdopted = (wallet: { createObsidionAccount: ReturnType<typeof vi.fn> }) => {
  expect(wallet.createObsidionAccount).not.toHaveBeenCalled()
  expect(h.addWebauthnAccount).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  const store = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  h.awaitHandoffMaterial.mockResolvedValue(null)
  h.readNameOf.mockResolvedValue(nameOf("alice"))
  // No L1 account for an unhinted sign-in's installed-key read.
  h.getCode.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllGlobals())

describe("enterWithPasskey under a credential hint", () => {
  it("one assertion pinned to the hinted credential, then the anchors, then the same adoption", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    ceremony.asserts.length = 0
    const wallet = walletFor(a.secretKey)
    const result = await enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(result).toMatchObject({ entered: true, handle: "alice", address: ADDR })
    expect(ceremony.asserts).toEqual([[a.credentialId]])
    expect(ceremony.assertRequests[0]!.prfSecondSalt).toBeDefined()
    expect(h.awaitHandoffMaterial).not.toHaveBeenCalled()
    expect((await service.getSecretKey())?.toString()).toBe(a.secretKey.toString())
    expect(getActiveCredentialId()).toBe(a.credentialId)
    expect(h.addWebauthnAccount).toHaveBeenCalledWith(
      "Account 1",
      `${ADDR}:complete`,
      expect.objectContaining({ credentialId: a.credentialId, pubkey: a.pubkey }),
    )
  })

  it("the pinned request does not depend on the posture the wallet reads", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    ceremony.asserts.length = 0
    await enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(ceremony.asserts).toEqual([[a.credentialId]])
  })

  it("the session's own key answers a hint naming its passkey with no ceremony", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    await committed(service, a)
    ceremony.asserts.length = 0
    const { gate } = gateFor()
    const result = await enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(result).toMatchObject({ entered: true, handle: "alice" })
    expect(ceremony.asserts).toEqual([])
    expect(gate).not.toHaveBeenCalled()
  })

  it("a held key for another passkey does not answer: the ceremony runs pinned to the hint", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    const c = await service.createPasskey("@carol")
    await committed(service, c)
    ceremony.asserts.length = 0
    const result = await enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(result).toMatchObject({ entered: true, handle: "alice" })
    expect(ceremony.asserts).toEqual([[a.credentialId]])
    expect(getActiveCredentialId()).toBe(a.credentialId)
  })

  it("another credential answering the pinned request is the mismatch refusal, nothing written", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    const b = await service.createPasskey("@bob")
    ceremony.opts.assertOverride = () => b.credentialId
    const wallet = walletFor(a.secretKey)
    await expect(
      enterWithPasskey(wallet, config, "alice", {
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toBeInstanceOf(PasskeyMismatchError)
    nothingAdopted(wallet)
    expect(await service.rootCredentialId()).toBeUndefined()
    expect(service.isUnlocked()).toBe(false)
  })

  it("a hint that names a key other than this browser's record for the credential is the same refusal", async () => {
    const { service, storage } = phone()
    const a = await service.createPasskey("@alice")
    // The record holds a different key than the one the passkey signs with.
    await new WebPasskeyIdentityMap(storage, "localhost").upsert({
      credentialId: a.credentialId,
      l2Address: ADDR,
      pubkey: "ab".repeat(64),
      isMskRoot: true,
    })
    const wallet = walletFor(a.secretKey)
    await expect(
      enterWithPasskey(wallet, config, "alice", {
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toBeInstanceOf(PasskeyMismatchError)
    nothingAdopted(wallet)
    expect(service.isUnlocked()).toBe(false)
  })

  it("a closed sheet propagates as the browser's own error", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    ceremony.opts.assertOverride = () => {
      throw new DOMException("Dismissed", "NotAllowedError")
    }
    const wallet = walletFor(a.secretKey)
    await expect(
      enterWithPasskey(wallet, config, "alice", {
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toMatchObject({ name: "NotAllowedError" })
    nothingAdopted(wallet)
  })

  it("the service's other refusals keep their class, and a cancelled attempt reads as the cancel", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    ceremony.opts.prfAtAssert = false
    await expect(
      enterWithPasskey(walletFor(a.secretKey), config, "alice", {
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toMatchObject({ name: "NoPrfError" })
    ceremony.opts.prfAtAssert = true
    const { gate, controller } = gateFor()
    controller.abort()
    await expect(
      enterWithPasskey(walletFor(a.secretKey), config, "alice", {
        contractService: {} as never,
        gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toSatisfy(isGateCancelled)
  })

  it("only the selected tag names the claim: a remembered tag for the account is not consulted", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    h.readNameOf.mockResolvedValue(nameOf("bob"))
    remember(a, "bob")
    const result = await enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(result).toMatchObject({ entered: false, reason: "confirm" })
  })

  it("no anchor: unknown carries the answering credential and every derived address", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const wallet = walletFor(a.secretKey)
    const result = await enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: [],
      hints: hint(a),
    })
    expect(result).toEqual({
      entered: false,
      reason: "unknown",
      credentialId: a.credentialId,
      pubkey: a.pubkey,
      addresses: expect.arrayContaining([ADDR, OTHER]),
      observed: expect.objectContaining({ credentialId: a.credentialId }),
      storedAddressMismatch: false,
    })
    if (result.entered || result.reason !== "unknown") throw new Error("unreachable")
    expect(result.addresses).toHaveLength(2)
    expect(diagnoseUnknown(result, ADDR)).toBe("REGISTRY_UNANCHORED")
    expect(diagnoseUnknown(result, ADDR.toUpperCase())).toBe("REGISTRY_UNANCHORED")
    expect(diagnoseUnknown(result, ELSEWHERE)).toBe("PASSKEY_KEY_MISMATCH")
    nothingAdopted(wallet)
    expect(service.isUnlocked()).toBe(false)
  })

  it("this browser's record for the credential no longer reproducing is the key mismatch, whatever derives", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    await record(service, a, ELSEWHERE)
    const wallet = walletFor(a.secretKey)
    const result = await enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
    })
    expect(result).toMatchObject({
      entered: false,
      reason: "unknown",
      credentialId: a.credentialId,
      storedAddressMismatch: true,
    })
    if (result.entered || result.reason !== "unknown") throw new Error("unreachable")
    expect(result.addresses).toContain(ADDR)
    expect(diagnoseUnknown(result, ADDR)).toBe("PASSKEY_KEY_MISMATCH")
    nothingAdopted(wallet)
  })

  it("an address derivation that fails keeps its own error, not the diagnosis", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    await record(service, a, ELSEWHERE)
    const wallet = walletFor(a.secretKey, {
      deriveAccountAddress: async () => {
        throw new Error("pxe down")
      },
    })
    await expect(
      enterWithPasskey(wallet, config, "alice", {
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: registry,
        hints: hint(a),
      }),
    ).rejects.toThrow(/pxe down/)
  })

  it("a plain enter's unknown carries the answering credential and its evidence, no verdict", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const result = await enterWithPasskey(walletFor(a.secretKey), config, undefined, {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: [],
      chooser: true,
    })
    expect(result).toMatchObject({
      entered: false,
      reason: "unknown",
      credentialId: a.credentialId,
      pubkey: a.pubkey,
    })
    if (result.entered || result.reason !== "unknown") throw new Error("unreachable")
    // No record was mismatched, so there is no verdict — the tag path diagnoses it instead.
    expect(result.verdict).toBeUndefined()
    expect(result.observed).toBeDefined()
    expect(h.getCode).toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe("strictTag on the session's own key", () => {
  it("refuses the remembered tag and lands on confirm; the plain entry takes it", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    await committed(service, a)
    h.readNameOf.mockResolvedValue(nameOf("bob"))
    remember(a, "bob")
    const wallet = walletFor(a.secretKey)
    const strict = await enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      strictTag: true,
      signal: new AbortController().signal,
    })
    expect(strict).toMatchObject({ entered: false, reason: "confirm" })
    const plain = await enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
    })
    expect(plain).toMatchObject({ entered: true, handle: "bob" })
  })
})

describe("a cancel ends the hinted sign-in wherever it lands", () => {
  const LOCK = "webwallet.passkey-identity-map"

  it("before the gate: neither the gate nor the prompt starts", async () => {
    const { service, ceremony } = phone()
    const a = await service.createPasskey("@alice")
    const cache = deferred<undefined>()
    vi.spyOn(service, "recoverFromCache").mockReturnValueOnce(cache.promise)
    const cancel = new AbortController()
    const { gate } = gateFor()
    const wallet = walletFor(a.secretKey)
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await tick()
    cancel.abort()
    cache.resolve(undefined)
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(gate).not.toHaveBeenCalled()
    expect(ceremony.asserts).toEqual([])
    nothingAdopted(wallet)
  })

  it("during the anchor probe: nothing adopted, nothing stored", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const probe = deferred<"anchored">()
    const probing = deferred<void>()
    const tier: AnchorTier[] = [
      {
        name: "registry",
        probes: [
          async () => {
            probing.resolve()
            return probe.promise
          },
        ],
      },
    ]
    const cancel = new AbortController()
    const wallet = walletFor(a.secretKey)
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: tier,
      hints: hint(a),
      signal: cancel.signal,
    })
    await probing.promise
    cancel.abort()
    probe.resolve("anchored")
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    nothingAdopted(wallet)
    expect(await service.rootCredentialId()).toBeUndefined()
    expect(getActiveStorageId()).toBeNull()
  })

  it("during the name read: nothing adopted", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const name = deferred<string>()
    h.readNameOf.mockImplementationOnce(() => name.promise)
    const cancel = new AbortController()
    const wallet = walletFor(a.secretKey)
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await until(() => h.readNameOf.mock.calls.length === 1)
    cancel.abort()
    name.resolve(nameOf("alice"))
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    nothingAdopted(wallet)
    expect(await service.rootCredentialId()).toBeUndefined()
  })

  it("while the account is being built: no record, no commit", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const building = deferred<typeof account>()
    const createObsidionAccount = vi.fn(() => building.promise)
    const wallet = walletFor(a.secretKey, { createObsidionAccount })
    const cancel = new AbortController()
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await until(() => createObsidionAccount.mock.calls.length === 1)
    cancel.abort()
    building.resolve(account)
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(await service.rootCredentialId()).toBeUndefined()
    expect(service.isUnlocked()).toBe(false)
    expect(h.addWebauthnAccount).not.toHaveBeenCalled()
  })

  it("while the record waits on the identity map's lock: no record written", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const held = deferred<void>()
    const holding = withWebLock(LOCK, () => held.promise)
    const queued = deferred<void>()
    const upsert = WebPasskeyIdentityMap.prototype.upsert
    vi.spyOn(WebPasskeyIdentityMap.prototype, "upsert").mockImplementation(function (
      this: WebPasskeyIdentityMap,
      ...args
    ) {
      queued.resolve()
      return upsert.apply(this, args)
    })
    const cancel = new AbortController()
    const entering = enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await queued.promise
    cancel.abort()
    held.resolve()
    await holding
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(await service.rootCredentialId()).toBeUndefined()
    expect(service.isUnlocked()).toBe(false)
    expect(h.addWebauthnAccount).not.toHaveBeenCalled()
  })

  it("inside the commit: the record stays, the session does not move, nothing cached", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const deriving = deferred<string>()
    h.storageIdFromSecret.mockImplementationOnce(() => deriving.promise)
    const cancel = new AbortController()
    const entering = enterWithPasskey(walletFor(a.secretKey), config, "alice", {
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await until(() => h.storageIdFromSecret.mock.calls.length === 1)
    cancel.abort()
    deriving.resolve("storage-id")
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(await service.rootCredentialId()).toBe(a.credentialId)
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(readCachedMsk()).toBeNull()
    expect(service.isUnlocked()).toBe(false)
    expect(h.addWebauthnAccount).not.toHaveBeenCalled()
  })

  it("on the session's own key, with no gate attempt: the session stays as it was", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    await committed(service, a)
    const before = {
      storageId: getActiveStorageId(),
      credentialId: getActiveCredentialId(),
      cache: readCachedMsk(),
    }
    const name = deferred<string>()
    h.readNameOf.mockImplementationOnce(() => name.promise)
    const gate = vi.fn(async () => ({ signal: new AbortController().signal, reach: "unknown" as const }))
    const cancel = new AbortController()
    const wallet = walletFor(a.secretKey)
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate,
      tiers: registry,
      hints: hint(a),
      signal: cancel.signal,
    })
    await until(() => h.readNameOf.mock.calls.length === 1)
    cancel.abort()
    name.resolve(nameOf("alice"))
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(gate).not.toHaveBeenCalled()
    nothingAdopted(wallet)
    expect(getActiveStorageId()).toBe(before.storageId)
    expect(getActiveCredentialId()).toBe(before.credentialId)
    expect(readCachedMsk()).toEqual(before.cache)
  })

  it("the gate's attempt cancelled after the anchors ends the sign-in too", async () => {
    const { service } = phone()
    const a = await service.createPasskey("@alice")
    const name = deferred<string>()
    h.readNameOf.mockImplementationOnce(() => name.promise)
    const { gate, controller } = gateFor()
    const wallet = walletFor(a.secretKey)
    const entering = enterWithPasskey(wallet, config, "alice", {
      contractService: {} as never,
      gate,
      tiers: registry,
      hints: hint(a),
    })
    await until(() => h.readNameOf.mock.calls.length === 1)
    controller.abort()
    name.resolve(nameOf("alice"))
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    nothingAdopted(wallet)
  })
})

describe("lookupPasskeyByTag", () => {
  const ACCOUNT = `0x${"44".repeat(20)}`
  const id = (fill: number) => Buffer.alloc(16, fill).toString("base64url")
  const key = (fill: number) => ({
    qx: `0x${fill.toString(16).padStart(2, "0").repeat(32)}`,
    qy: `0x${(fill + 1).toString(16).padStart(2, "0").repeat(32)}`,
  })
  const resolved = () =>
    h.resolveTagForCommit.mockResolvedValue({
      status: "resolved",
      account: ACCOUNT,
      l2Address: ADDR,
      rollupId: "1",
      sipaStealthPublicKey: { x: 1n, y: 2n },
      xmtpAddress: "0xeoa",
    })

  it("two keys on-chain: the first in order is the candidate, and more were there", async () => {
    resolved()
    h.readAuthKeys.mockResolvedValue([
      { key: key(0x10), metadata: credentialIdToMetadata(id(1)) },
      { key: key(0x20), metadata: credentialIdToMetadata(id(2)) },
    ])
    expect(await lookupPasskeyByTag("alice")).toEqual({
      kind: "resolved",
      tag: "alice",
      candidate: { credentialId: id(1), pubkeyHex: `${"10".repeat(32)}${"11".repeat(32)}` },
      l2Address: ADDR,
      moreKeys: true,
    })
    expect(h.resolveTagForCommit).toHaveBeenCalledWith("alice")
    expect(h.readAuthKeys).toHaveBeenCalledWith(ACCOUNT, 8)
  })

  it("one key: no more keys", async () => {
    resolved()
    h.readAuthKeys.mockResolvedValue([{ key: key(0x10), metadata: credentialIdToMetadata(id(1)) }])
    expect(await lookupPasskeyByTag("alice")).toMatchObject({ kind: "resolved", moreKeys: false })
  })

  it("the reader's non-answers pass through, and a read that cannot reach the chain throws", async () => {
    h.resolveTagForCommit.mockResolvedValue({ status: "notFound" })
    expect(await lookupPasskeyByTag("nobody")).toEqual({ kind: "notFound" })
    resolved()
    h.readAuthKeys.mockResolvedValue([])
    expect(await lookupPasskeyByTag("alice")).toEqual({ kind: "noKeyInstalled", account: ACCOUNT })
    h.readAuthKeys.mockRejectedValue(new Error("rpc down"))
    await expect(lookupPasskeyByTag("alice")).rejects.toThrow(/rpc down/)
  })
})
