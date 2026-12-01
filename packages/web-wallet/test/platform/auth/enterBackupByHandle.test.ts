// @vitest-environment node
/**
 * A fresh-browser sign-in whose installed-key read names no account: the account the passkey's user
 * handle names is read, and a backup that account installed opens its envelope from the one
 * assertion. A root, whose handle names no such account, keeps its second assertion.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it, vi } from "vitest"
import { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"
import {
  account,
  accountOf,
  accounts,
  ADDR,
  freshBrowserWithPasskey,
  gateFor,
  h,
  masterKeyOnly,
  nameAlice,
  page,
  serviceOver,
  signInDeps,
  signInHooks,
} from "../../support/freshBrowserSignIn"
import { recoveryLogsHolding } from "../../support/recoveryLogs"
import { openTestSession } from "../../support/session"
import type { WebAlphaAuthService } from "../../../src/platform/auth/WebAlphaAuthService"

const { enterWithPasskey } = await import(
  "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
)
const { credentialIdToMetadata, parseKeyMetadata } = await import("@obsidion/front-core")
/** A key as a tag read lists it. */
const listed = (pubkeyHex: string, metadata: `0x${string}`) => ({
  pubkeyHex,
  metadata,
  parsed: parseKeyMetadata(metadata),
})
const OXIDE_ACCOUNT = `0x${"33".repeat(20)}` as const
/** The account factory the installed-key read's catalog names. */
const FACTORY = `0x${"11".repeat(20)}` as const
const resolvedTo = (keys: ReturnType<typeof listed>[]) => async (tag: string) => ({
  kind: "resolved" as const,
  tag,
  account: OXIDE_ACCOUNT,
  l2Address: ADDR,
  keys,
  moreKeys: keys.length > 1,
})

signInHooks()

describe("a sign-in whose passkey's master key names no account reads the account its handle names", () => {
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

  type Created = Awaited<ReturnType<typeof freshBrowserWithPasskey>>["created"]
  type Lookup = NonNullable<Parameters<typeof enterWithPasskey>[3]["lookup"]>
  /** The credential listed by hash under `pubkey`, beside an envelope sealed under another PRF. */
  async function backupListing(created: Created, pubkey: string) {
    const { sealMasterKey } = await import("@obsidion/front-core")
    const { backupKeyEntry } = await import("@obsidion/sdk")
    const envelope = await sealMasterKey({
      masterKey: new Uint8Array(created.secretKey.toBuffer()),
      prfOutput: new Uint8Array(32).fill(9),
      slot: "first",
      account: OXIDE_ACCOUNT,
      credentialId: created.credentialId,
    })
    const { metadata } = backupKeyEntry({
      pubkey: { qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` },
      credentialId: credentialIdToMetadata(created.credentialId),
      envelope: `0x${Buffer.from(envelope).toString("hex")}`,
    })
    return listed(pubkey, metadata)
  }
  const rootLookups: [string, (created: Created) => Promise<Lookup>][] = [
    ["names no account", async () => async () => ({ kind: "notFound" as const })],
    [
      "lists the credential as a root",
      async (created) =>
        resolvedTo([listed(created.pubkey, credentialIdToMetadata(created.credentialId))]),
    ],
    ["cannot be read", async () => async () => Promise.reject(new Error("rpc down"))],
    [
      "names an account whose envelope for it does not open",
      async (created) => resolvedTo([await backupListing(created, created.pubkey)]),
    ],
    [
      "names an account that lists the credential under another key",
      async (created) => resolvedTo([await backupListing(created, "ef".repeat(64))]),
    ],
  ]

  it.each(rootLookups)(
    "a root whose handle %s keeps its second assertion",
    async (_, lookupFor) => {
      const { ceremony, created, wallet } = await freshBrowserWithPasskey()
      const result = await enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: masterKeyOnly(created.secretKey),
        chooser: true,
        lookup: await lookupFor(created),
      })
      expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
      expect(ceremony.asserts).toHaveLength(2)
    },
  )

  it("an adopt that fails for any other reason ends the sign-in with that error", async () => {
    const { ceremony, created, wallet } = await freshBrowserWithPasskey()
    const service = h.service as WebAlphaAuthService
    const begin = service.beginRecovery.bind(service)
    const failure = new Error("account store unavailable")
    vi.spyOn(service, "beginRecovery").mockImplementation(async (...request) => {
      const begun = await begin(...request)
      return "adopt" in begun ? { ...begun, adopt: () => Promise.reject(failure) } : begun
    })
    await expect(
      enterWithPasskey(wallet as never, page, undefined, {
        signIn: signInDeps,
        contractService: {} as never,
        gate: gateFor().gate,
        tiers: masterKeyOnly(created.secretKey),
        chooser: true,
        lookup: resolvedTo([await backupListing(created, created.pubkey)]),
      }),
    ).rejects.toBe(failure)
    expect(ceremony.asserts).toHaveLength(1)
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

  /** Real time with the fake clock held still: whether `done` comes true within two seconds. */
  async function clockHeldUntil(done: () => boolean) {
    const deadline = performance.now() + 2_000
    while (!done() && performance.now() < deadline) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    return done()
  }

  it.each([
    ["stalls", 5_000, () => new Promise<never>(() => {})],
    ["fails", 0, () => Promise.reject(new Error("rpc down"))],
  ])(
    "a root whose installed-key read %s is asked again without waiting on its handle",
    async (_, budget, read) => {
      const { ceremony, created, wallet } = await freshBrowserWithPasskey()
      let reading = false
      const unread = {
        ...(page as object),
        readInstalledPasskeyKey: () => {
          reading = true
          return read()
        },
      } as never
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      try {
        let settled = false
        const entering = enterWithPasskey(wallet as never, unread, undefined, {
          signIn: signInDeps,
          contractService: {} as never,
          gate: gateFor().gate,
          tiers: masterKeyOnly(created.secretKey),
          chooser: true,
          lookup: () => new Promise(() => {}),
        }).finally(() => (settled = true))
        expect(await clockHeldUntil(() => reading)).toBe(true)
        await vi.advanceTimersByTimeAsync(budget)
        expect(await clockHeldUntil(() => ceremony.asserts.length === 2)).toBe(true)
        while (!settled) {
          await new Promise((resolve) => setImmediate(resolve))
          await vi.advanceTimersByTimeAsync(1_000)
        }
        expect(await entering).toMatchObject({ entered: false, reason: "unclaimed" })
      } finally {
        vi.useRealTimers()
      }
    },
  )
})

describe("a backup L1 does not hold yet settles through the pointer its broadcast wrote", () => {
  it("one assertion opens the pointer's envelope, and the account record names the whole set", async () => {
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
    const keyOf = (pubkey: string) =>
      ({ qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` } as const)
    const backupEntry = backupKeyEntry({
      pubkey: keyOf(backup.pubkey),
      credentialId: credentialIdToMetadata(backup.credentialId),
      envelope: envelopeHex,
    })
    const record = {
      sequence: 1n,
      rollupVersion: 1n,
      factory: OXIDE_ACCOUNT,
      tag: "alice",
      fee: 0n,
      keys: [
        { key: keyOf(root.pubkey), metadata: credentialIdToMetadata(root.credentialId) },
        backupEntry,
      ],
    }
    nameAlice()
    const set = [root.pubkey, backup.pubkey]
    const derive = async (msk: Fr, keys: readonly string[]) =>
      msk.equals(root.secretKey) && keys.join() === set.join() ? ADDR : "0xbb"
    const wallet = { deriveAccountAddress: derive, createObsidionAccount: async () => account }
    const service = (h.service = serviceOver(ceremony))
    openTestSession({ auth: service })
    ceremony.asserts.length = 0
    ceremony.opts.assertOverride = () => backup.credentialId
    const { accountRecordEntries, backupPointerEntry, deriveMskFromPrfOutput } = await import(
      "@obsidion/sdk"
    )
    const { recoverySecret } = await import("@obsidion/front-core")
    const backupCandidate = deriveMskFromPrfOutput(ceremony.prfFor(backup.credentialId, "first"))
    const recorded = {
      ...(page as object),
      recoveryLogs: recoveryLogsHolding([
        ...(await accountRecordEntries(recoverySecret(root.secretKey), record)),
        await backupPointerEntry(recoverySecret(backupCandidate), {
          account: OXIDE_ACCOUNT,
          envelope: envelopeHex,
          key: keyOf(backup.pubkey),
        }),
      ]),
    } as never
    const result = await enterWithPasskey(wallet as never, recorded, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: masterKeyOnly(root.secretKey),
      chooser: true,
      lookup: async () => ({ kind: "notFound" as const }),
    })
    expect(result).toMatchObject({ entered: true, address: ADDR })
    expect(ceremony.asserts).toHaveLength(1)
    expect(await service.accountRecord(ADDR)).toMatchObject({
      credentialId: backup.credentialId,
      passkeySet: set,
      backup: { account: OXIDE_ACCOUNT, envelope: envelopeHex },
    })
  })
})

describe("a root L1 does not hold yet settles from the account record, which names its backup", () => {
  it("a registration resumed from this browser installs the backup the record names", async () => {
    const { pubkeyToR1KeyArg, sealMasterKey } = await import("@obsidion/front-core")
    const { accountRecordEntries, backupKeyEntry } = await import("@obsidion/sdk")
    const { recoverySecret } = await import("@obsidion/front-core")
    const { accountBackupFor, backupRecordFor } = await import(
      "../../../src/platform/auth/WebPasskeyIdentityMap"
    )
    const ceremony = new FakePasskeyCeremony({ route: "local", manager: "icloud" })
    const root = await serviceOver(ceremony).createPasskey("@alice")
    const backup = await serviceOver(ceremony).createPasskey("@alice")
    const owner = accountOf(root.secretKey)
    const envelope = await sealMasterKey({
      masterKey: new Uint8Array(root.secretKey.toBuffer()),
      prfOutput: ceremony.prfFor(backup.credentialId, "first"),
      slot: "first",
      account: owner,
      credentialId: backup.credentialId,
    })
    const envelopeHex = `0x${Buffer.from(envelope).toString("hex")}` as const
    const keyOf = (pubkey: string) =>
      ({ qx: `0x${pubkey.slice(0, 64)}`, qy: `0x${pubkey.slice(64)}` } as const)
    const backupEntry = backupKeyEntry({
      pubkey: keyOf(backup.pubkey),
      credentialId: credentialIdToMetadata(backup.credentialId),
      envelope: envelopeHex,
    })
    const record = {
      sequence: 1n,
      rollupVersion: 1n,
      factory: FACTORY,
      tag: "alice",
      fee: 0n,
      keys: [
        { key: keyOf(root.pubkey), metadata: credentialIdToMetadata(root.credentialId) },
        backupEntry,
      ],
    }
    const set = [root.pubkey, backup.pubkey]
    const derive = async (msk: Fr, keys: readonly string[]) =>
      msk.equals(root.secretKey) && keys.join() === set.join() ? ADDR : "0xbb"
    const wallet = { deriveAccountAddress: derive, createObsidionAccount: async () => account }
    h.service = serviceOver(ceremony)
    openTestSession({ auth: h.service })
    ceremony.asserts.length = 0
    ceremony.opts.assertOverride = () => root.credentialId
    const recorded = {
      ...(page as object),
      recoveryLogs: recoveryLogsHolding(
        await accountRecordEntries(recoverySecret(root.secretKey), record),
      ),
    } as never
    const result = await enterWithPasskey(wallet as never, recorded, undefined, {
      signIn: signInDeps,
      contractService: {} as never,
      gate: gateFor().gate,
      tiers: masterKeyOnly(root.secretKey),
      chooser: true,
      lookup: async () => ({ kind: "notFound" as const }),
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed", recordTag: "alice" })
    expect(ceremony.asserts).toHaveLength(1)
    // What the resumed registration reads, and the install it rebuilds from it.
    const { passkeyMap } = openTestSession().device.get()
    const found = accountBackupFor(passkeyMap, "localhost", ADDR)
    expect(found).toBeDefined()
    expect(
      backupKeyEntry({
        pubkey: pubkeyToR1KeyArg(found!.pubkeyHex),
        credentialId: found!.credentialId,
        envelope: found!.envelope,
      }),
    ).toEqual(backupEntry)
    expect(backupRecordFor(passkeyMap, backup.credentialId)).toMatchObject({
      backup: { account: owner, envelope: envelopeHex },
      passkeySet: set,
    })
  })
})
