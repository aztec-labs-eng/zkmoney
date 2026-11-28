// @vitest-environment node
/**
 * A fresh-browser sign-in over the real auth service and real P-256 signatures, with only an anchor
 * that looks at the master key (as the campaign's signup record does). The key a registry-named L1
 * account installed is the credential's own, so the sign-in takes one assertion and adopts that
 * key; a nameless account is not read, and the second assertion recovers the same one.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AnchorTier, CandidateProbe, Page } from "@obsidion/front-core"
import { getContractAddress } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WebSignIn } from "../../../src/app/signInDeps"
import { fakeReads } from "../../support/fakeReads"
import { testPage, committed, pageOver, testPlatform, closeTestSession } from "../../support/page"
import { openTestSession } from "../../support/session"
import { commitSecret, handOffAccount } from "../../../src/session/session"
import { recordingAccounts } from "../../support/accountRecord"
import { WebAlphaAuthService } from "../../../src/platform/auth/WebAlphaAuthService"
import { cachedMsk } from "../../../src/platform/storage/activeStorage"
import { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"

const h = vi.hoisted(() => ({
  service: undefined as unknown,
  /** The installed-key read's name read; the resolver's control below stays nameless. */
  readNameOf: vi.fn(),
  getCode: vi.fn(),
  readAuthKeys: vi.fn(),
  /** The published generations a test wants read instead of the unnamed default. */
  generations: undefined as unknown,
}))

const FACTORY = `0x${"11".repeat(20)}` as const
const NAME = `0x${"ab".repeat(32)}`
const NAMELESS = `0x${"0".repeat(64)}`
/** One published generation that admits, holding no name: the legitimate new-user control. */
const unnamedGenerations = {
  reader: {
    readNameOf: async () => NAMELESS,
    readAccountMetadataRegistry: async () => `0x${"23".repeat(20)}`,
    readUserRecord: async () => null,
    readNamePortalRegistry: async () => `0x${"22".repeat(20)}`,
    readFactoryImplementation: async () => getContractAddress({ from: FACTORY, nonce: 1n }),
  },
  registry: `0x${"22".repeat(20)}`,
  rollupVersion: "1",
  catalog: [
    {
      fpcAddress: `0x${"0b".repeat(32)}`,
      accountFactory: FACTORY,
      namePortal: `0x${"11".repeat(19)}ee`,
      rollupVersion: "1",
    },
  ],
}
/** The L1 reads the installed-key read takes. */
const installedReader = {
  readNameOf: h.readNameOf,
  getCode: h.getCode,
  readAuthKeysCounted: async (account: string, max: number) => {
    const entries = await h.readAuthKeys(account, max)
    return { entries, authKeyCount: entries.length }
  },
}

const { enterWithPasskey } = await import(
  "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
)
const {
  composeWireNameHash,
  credentialIdToMetadata,
  deriveBootstrapKey,
  MAX_PASSKEY_CANDIDATES,
  parseKeyMetadata,
  readInstalledPasskeyKey,
} = await import("@obsidion/front-core")
/** A key as a tag read lists it. */
const listed = (pubkeyHex: string, metadata: `0x${string}`) => ({
  pubkeyHex,
  metadata,
  parsed: parseKeyMetadata(metadata),
})
const OXIDE_ACCOUNT = `0x${"33".repeat(20)}` as const
/** The Registry holds "alice" for the account, and its record names `ADDR`. */
const nameAlice = () => {
  h.generations = {
    ...unnamedGenerations,
    reader: {
      ...unnamedGenerations.reader,
      readNameOf: async () => composeWireNameHash("alice", "zkmoney.eth"),
      readUserRecord: async () => ({ l2Address: ADDR, rollupVersion: 1n }),
    },
  }
}
let accounts = recordingAccounts()
/** What a sign-in reads beside its request: the account records and the session it starts in. */
const signInDeps: WebSignIn = {
  get accounts() {
    return accounts
  },
  get session() {
    const { device, page } = openTestSession()
    return { auth: h.service as never, device, page }
  },
  commit: commitSecret,
  handOff: handOffAccount,
}
const { predictAccountAddressLocally } = await import("@obsidion/l1-contracts/account.js")
/** The L1 account the installed-key read predicts for a master key under the catalog's factory. */
const accountOf = (secret: Fr) =>
  predictAccountAddressLocally(FACTORY, deriveBootstrapKey(secret).address)

const ADDR = `0x${"aa".repeat(32)}`
const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
const oxideTuple = async () => ({
  accountFactory: `0x${"11".repeat(20)}`,
  registry: `0x${"22".repeat(20)}`,
  ensDomain: "zkmoney.eth",
})
const page = {
  config: { rpId: "localhost" },
  platform: testPlatform(),
  chain: fakeReads({ oxideTuple }),
  oxideGenerations: async () => h.generations ?? unnamedGenerations,
  readAuthKeys: (account: string) =>
    installedReader.readAuthKeysCounted(account, MAX_PASSKEY_CANDIDATES),
  readInstalledPasskeyKey: (
    ...[masterKeys, pubkeyCandidates, deps]: Parameters<Page["readInstalledPasskeyKey"]>
  ) => readInstalledPasskeyKey(masterKeys, pubkeyCandidates, { ...deps, reader: installedReader }),
} as never

/** A gate that starts one attempt, picks `route`, and lets the approve-again tap through. */
function gateFor(route?: "this-device" | "phone" | "security-key") {
  const controller = new AbortController()
  const gate = vi.fn(async (options?: { again?: AbortSignal }) => ({
    signal: options?.again ?? controller.signal,
    reach: "unknown" as const,
    ...(route ? { route } : {}),
  }))
  return { gate, controller }
}

const serviceOver = (ceremony: FakePasskeyCeremony) =>
  new WebAlphaAuthService({
    ...pageOver(testPage().database),
    rpId: "localhost",
    ceremony,
    posture: () => "phone",
  })

/** A laptop whose browser labels a cross-device answer as its own, or one that does not. */
const laptopOver = (ceremony: FakePasskeyCeremony, misreportsCrossDevice: boolean) =>
  new WebAlphaAuthService({
    ...pageOver(testPage().database),
    rpId: "localhost",
    ceremony,
    posture: () => "laptop",
    misreportsCrossDevice: () => misreportsCrossDevice,
  })

/** A passkey created on one browser, and a second browser with nothing stored signing in with it. */
async function freshBrowserWithPasskey(manager: "icloud" | "gpm" = "icloud") {
  const ceremony = new FakePasskeyCeremony({ route: "local", manager })
  const created = await serviceOver(ceremony).createPasskey("@alice")
  h.service = serviceOver(ceremony)
  openTestSession({ auth: h.service })
  ceremony.asserts.length = 0
  const createObsidionAccount = vi.fn(async () => account)
  // Only the passkey's own master key AND its own signing key derive the account.
  const deriveAccountAddress = vi.fn(async (msk: Fr, [pubkeyHex]: readonly string[]) => ({
    toString: () =>
      msk.equals(created.secretKey) && pubkeyHex === created.pubkey ? ADDR : `0x${"bb".repeat(32)}`,
  }))
  const wallet = { deriveAccountAddress, createObsidionAccount }
  return { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress }
}

const store = new Map<string, string>()
/** What this browser holds in `localStorage`, for asserting that a refusal wrote nothing. */
const held = () => JSON.stringify([...store].sort())

beforeEach(() => {
  accounts = recordingAccounts()
})
beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  h.generations = undefined
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  h.readNameOf.mockResolvedValue(NAMELESS)
  h.getCode.mockResolvedValue(undefined)
  h.readAuthKeys.mockResolvedValue([])
})
afterEach(() => vi.unstubAllGlobals())
afterEach(closeTestSession)

describe("a sign-in anchored only by the master key adopts the credential's real key", () => {
  const masterKeyOnly = (secret: Fr): AnchorTier[] => {
    const probe: CandidateProbe = async (msk) => (msk.equals(secret) ? "anchored" : "absent")
    return [{ name: "campaign", probes: [probe] }]
  }

  const authKey = (pubkey: string) => ({
    key: { qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` },
    metadata: `0x${"07".repeat(16)}`,
  })
  /** The credential's own key, as registration installs it on the L1 account. */
  const installed = (created: { pubkey: string; credentialId: string }) => {
    h.getCode.mockResolvedValue("0x6080")
    h.readAuthKeys.mockResolvedValue([
      { ...authKey(created.pubkey), metadata: credentialIdToMetadata(created.credentialId) },
    ])
  }
  /** Only the passkey's own master key names an account; the signature's sibling candidate does not. */
  const namesOnly = (secret: Fr) =>
    h.readNameOf.mockImplementation(async (_registry: string, at: string) =>
      at === accountOf(secret) ? NAME : NAMELESS,
    )

  it("a named account's installed key settles the sign-in in one assertion", async () => {
    const { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress } =
      await freshBrowserWithPasskey()
    namesOnly(created.secretKey)
    installed(created)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(h.readAuthKeys).toHaveBeenCalled()
    expect(ceremony.asserts).toHaveLength(1)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, [key]]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
    expect(await accounts().get()).toMatchObject({
      completeAddress: `${ADDR}:complete`,
      signKeyConfig: {
        webauthnData: { credentialId: created.credentialId, pubkey: created.pubkey },
      },
    })
  })

  it("two named accounts holding the key with different sets: ambiguous before any second assertion", async () => {
    const { ceremony, created, wallet, createObsidionAccount } = await freshBrowserWithPasskey()
    h.readNameOf.mockResolvedValue(NAME)
    h.getCode.mockResolvedValue("0x6080")
    h.readAuthKeys.mockImplementation(async (at: string) =>
      at === accountOf(created.secretKey)
        ? [authKey(created.pubkey)]
        : [authKey(created.pubkey), authKey("ef".repeat(64))],
    )
    const { gate } = gateFor()
    const before = held()
    await expect(
      enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate,
        tiers: masterKeyOnly(created.secretKey),
        chooser: true,
      }),
    ).rejects.toMatchObject({ name: "AmbiguousPasskeyError" })
    expect(ceremony.asserts).toHaveLength(1)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(createObsidionAccount).not.toHaveBeenCalled()
    expect(await accounts().get()).toBeUndefined()
    expect(held()).toBe(before)
  })

  it("a nameless account's installed key is not read: the second assertion recovers the same key", async () => {
    const { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress } =
      await freshBrowserWithPasskey()
    installed(created)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(h.getCode).not.toHaveBeenCalled()
    expect(h.readAuthKeys).not.toHaveBeenCalled()
    expect(ceremony.asserts).toHaveLength(2)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, [key]]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
    expect(await accounts().get()).toMatchObject({
      completeAddress: `${ADDR}:complete`,
      signKeyConfig: {
        webauthnData: { credentialId: created.credentialId, pubkey: created.pubkey },
      },
    })
  })

  it("a record-present discoverable sign-in still carries the passkey's name on the unclaimed result", async () => {
    const { created, wallet } = await freshBrowserWithPasskey()
    // A device record for the credential (as storeAccount writes), so the returning discoverable
    // sign-in takes beginRecovery's record branch instead of the unsettled one. The name the passkey carries must survive that branch.
    await (h.service as WebAlphaAuthService).recordRecoveryMetadata({
      credentialId: created.credentialId,
      l2Address: ADDR,
      pubkey: created.pubkey,
      isMskRoot: true,
    })
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect((result as { userHandle?: string }).userHandle).toBe("@alice")
  })

  it("the name the passkey carries names a registered claim, with nothing typed", async () => {
    const { created, wallet } = await freshBrowserWithPasskey()
    nameAlice()
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: true, handle: "alice", address: ADDR })
  })

  const resolvedTo = (keys: ReturnType<typeof listed>[]) => async (tag: string) => ({
    kind: "resolved" as const,
    tag,
    account: OXIDE_ACCOUNT,
    l2Address: ADDR,
    keys,
    moreKeys: keys.length > 1,
  })

  it("a backup's user handle names its account: one assertion opens its envelope and enters", async () => {
    const { sealMasterKey } = await import("@obsidion/front-core")
    const { backupKeyEntry } = await import("@obsidion/sdk")
    const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud" })
    const root = await serviceOver(ceremony).createPasskey("@alice")
    const backup = await serviceOver(ceremony).createPasskey("@alice")
    const envelope = await sealMasterKey({
      masterKey: new Uint8Array(root.secretKey.toBuffer()),
      prfOutput: ceremony.prfFor(backup.credentialId, "first"),
      slot: "first",
      account: OXIDE_ACCOUNT,
      credentialId: backup.credentialId,
    })
    const envelopeHex = `0x${Buffer.from(envelope).toString("hex")}` as const
    const { metadata } = backupKeyEntry({
      pubkey: { qx: `0x${backup.pubkey.slice(0, 64)}`, qy: `0x${backup.pubkey.slice(64)}` },
      credentialId: credentialIdToMetadata(backup.credentialId),
      envelope: envelopeHex,
    })
    const lookup = resolvedTo([
      listed(root.pubkey, credentialIdToMetadata(root.credentialId)),
      listed(backup.pubkey, metadata),
    ])
    nameAlice()
    const set = [root.pubkey, backup.pubkey]
    const derive = async (msk: Fr, keys: readonly string[]) =>
      msk.equals(root.secretKey) && keys.join() === set.join() ? ADDR : "0xbb"
    const wallet = { deriveAccountAddress: derive, createObsidionAccount: async () => account }
    const service = (h.service = serviceOver(ceremony))
    openTestSession({ auth: service })
    ceremony.asserts.length = 0
    ceremony.opts.assertOverride = () => backup.credentialId
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: masterKeyOnly(root.secretKey),
      chooser: true,
      lookup,
    })
    expect(result).toMatchObject({ entered: true, handle: "alice", address: ADDR })
    expect(ceremony.asserts).toHaveLength(1)
    expect(await accounts().get()).toMatchObject({
      signKeyConfig: { webauthnData: { credentialId: backup.credentialId, pubkey: backup.pubkey } },
    })
    expect(await service.accountRecord(ADDR)).toMatchObject({
      credentialId: backup.credentialId,
      passkeySet: set,
      backup: { account: OXIDE_ACCOUNT, envelope: envelopeHex },
    })
  })

  it.each([
    ["names no account", async () => ({ kind: "notFound" as const })],
    ["lists the credential as a root", null],
    ["cannot be read", async () => Promise.reject(new Error("rpc down"))],
  ])("a root whose handle %s keeps its second assertion", async (_, read) => {
    const { ceremony, created, wallet } = await freshBrowserWithPasskey()
    const asRoot = resolvedTo([
      listed(created.pubkey, credentialIdToMetadata(created.credentialId)),
    ])
    const result = await enterWithPasskey(wallet as never, page, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
      lookup: read ?? asRoot,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(ceremony.asserts).toHaveLength(2)
  })

  it("a root whose handle's lookup never answers keeps its second assertion once the wait runs out", async () => {
    const { ceremony, created, wallet } = await freshBrowserWithPasskey()
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      let settled = false
      const entering = enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: masterKeyOnly(created.secretKey),
        chooser: true,
        lookup: () => new Promise(() => {}),
      }).finally(() => (settled = true))
      while (!settled) {
        await new Promise((resolve) => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(await entering).toMatchObject({ entered: false, reason: "unclaimed" })
      expect(ceremony.asserts).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  describe("on a laptop whose browser mislabels a cross-device answer", () => {
    /**
     * The phone's passkey, signed in from a laptop; `route` is which copy answers. Google Password
     * Manager derives differently per route, so the two routes reach the account by different slots.
     */
    async function laptopSignIn(route: "cross-device" | "local", misreports = true) {
      const setup = await freshBrowserWithPasskey("gpm")
      setup.ceremony.opts.route = route
      setup.ceremony.opts.attachment = "platform"
      h.service = laptopOver(setup.ceremony, misreports)
      openTestSession({ auth: h.service })
      const recorded = vi.spyOn(h.service as WebAlphaAuthService, "recordRecoveryMetadata")
      return { ...setup, recorded }
    }
    const signIn = (wallet: unknown, tiers: AnchorTier[]) =>
      enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate: gateFor("phone").gate,
        tiers,
        chooser: true,
      })

    /**
     * The account was built from the passkey's own master key, stored under it, and that key is
     * the one the session now holds, in memory and in the cache the next load restores from.
     */
    const committedTheAccount = async (
      created: { secretKey: Fr; pubkey: string; credentialId: string },
      createObsidionAccount: ReturnType<typeof vi.fn>,
    ) => {
      expect(createObsidionAccount).toHaveBeenCalledTimes(1)
      expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
      expect(await accounts().get()).toMatchObject({
        completeAddress: `${ADDR}:complete`,
        signKeyConfig: { webauthnData: { pubkey: created.pubkey } },
      })
      const service = h.service as WebAlphaAuthService
      expect((await service.getSecretKey())?.toString()).toBe(created.secretKey.toString())
      expect(cachedMsk(committed())).toMatchObject({
        credentialId: created.credentialId,
        msk: created.secretKey.toString(),
      })
      expect(committed().storageId).toBe(cachedMsk(committed())?.storageId)
    }
    const committedNothing = async (
      createObsidionAccount: ReturnType<typeof vi.fn>,
      before: string,
    ) => {
      expect(createObsidionAccount).not.toHaveBeenCalled()
      expect(await accounts().get()).toBeUndefined()
      expect(held()).toBe(before)
    }

    it("the phone over QR, mislabelled: the anchored candidate is committed, from the QR slot", async () => {
      const { created, wallet, recorded, createObsidionAccount } = await laptopSignIn(
        "cross-device",
      )
      const result = await signIn(wallet, masterKeyOnly(created.secretKey))
      expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
      await committedTheAccount(created, createObsidionAccount)
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({ prfSlot: "first" })
    })

    it("this Mac's own synced copy, honestly labelled: the same account, from the local slot", async () => {
      const { created, wallet, recorded, createObsidionAccount } = await laptopSignIn("local")
      const result = await signIn(wallet, masterKeyOnly(created.secretKey))
      expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
      await committedTheAccount(created, createObsidionAccount)
      expect(recorded.mock.calls[0]?.[0]).toMatchObject({ prfSlot: "second" })
    })

    it("no anchor for either candidate commits nothing", async () => {
      const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
      const before = held()
      const absent: CandidateProbe = async () => "absent"
      const result = await signIn(wallet, [{ name: "campaign", probes: [absent] }])
      expect(result).toMatchObject({ entered: false, reason: "unknown" })
      await committedNothing(createObsidionAccount, before)
    })

    describe("with the retired-rollup list failed to load", () => {
      beforeEach(() => {
        h.generations = { ...unnamedGenerations, catalogIncomplete: true }
      })

      it("refuses an account-less key instead of sending it to a name claim", async () => {
        const { created, wallet } = await laptopSignIn("local", false)
        await expect(signIn(wallet, masterKeyOnly(created.secretKey))).rejects.toMatchObject({
          name: "OxideIdentityUnavailableError",
        })
      })

      it("marks a key no anchor names as unresolved on an incomplete catalog, keeping its evidence", async () => {
        const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
        const before = held()
        const absent: CandidateProbe = async () => "absent"
        const result = await signIn(wallet, [{ name: "campaign", probes: [absent] }])
        expect(result).toMatchObject({ entered: false, reason: "unknown", catalogIncomplete: true })
        expect(result).toHaveProperty("addresses")
        await committedNothing(createObsidionAccount, before)
      })
    })

    describe("steered to the phone", () => {
      const phoneSignIn = (wallet: unknown, tiers: AnchorTier[], hints?: object) =>
        enterWithPasskey(wallet as never, page, undefined, {
          signIn: signInDeps,
          contractService: {} as never,
          gate: gateFor().gate,
          tiers,
          phone: true,
          ...(hints ? { hints: hints as never } : {}),
        })
      const PHONE_HINTS = ["hybrid", "security-key"]

      it("a held key never answers: the prompt runs, steered, and the phone's answer is committed", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "cross-device",
        )
        await signIn(wallet, masterKeyOnly(created.secretKey))
        expect(cachedMsk(committed())).toBeTruthy()
        const asked = ceremony.assertRequests.length
        createObsidionAccount.mockClear()
        const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey))
        expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
        expect(ceremony.assertRequests.length).toBeGreaterThan(asked)
        expect(ceremony.assertRequests[asked]!.hints).toEqual(PHONE_HINTS)
        expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
      })

      it("a pinned sign-in names the cross-device transports and the phone's hints", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "cross-device",
        )
        const asked = ceremony.assertRequests.length
        const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey), {
          credentialId: created.credentialId,
        })
        expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
        // The pinned request; the key-settling second one is deliberately unsteered.
        const request = ceremony.assertRequests[asked]!
        expect(request.hints).toEqual(PHONE_HINTS)
        expect(request.transports).toEqual(["hybrid", "usb", "nfc", "ble", "smart-card"])
        await committedTheAccount(created, createObsidionAccount)
      })

      it("this Mac's diverged copy answering anyway commits nothing", async () => {
        const { ceremony, created, wallet, createObsidionAccount } = await laptopSignIn(
          "local",
          false,
        )
        ceremony.creds.get(created.credentialId)!.secret = new Uint8Array(32).fill(7)
        const before = held()
        for (const hints of [undefined, { credentialId: created.credentialId }]) {
          const result = await phoneSignIn(wallet, masterKeyOnly(created.secretKey), hints)
          expect(result).toMatchObject({ entered: false, reason: "unknown" })
        }
        await committedNothing(createObsidionAccount, before)
      })
    })

    it("an anchor that names both candidates, or cannot answer, commits nothing", async () => {
      const { wallet, createObsidionAccount } = await laptopSignIn("cross-device")
      const before = held()
      const both: CandidateProbe = async () => "anchored"
      await expect(signIn(wallet, [{ name: "campaign", probes: [both] }])).rejects.toMatchObject({
        name: "AmbiguousPasskeyError",
      })
      const down: CandidateProbe = async () => {
        throw new Error("campaign unreachable")
      }
      await expect(signIn(wallet, [{ name: "campaign", probes: [down] }])).rejects.toThrow(
        /unreachable/,
      )
      await committedNothing(createObsidionAccount, before)
    })
  })
})
