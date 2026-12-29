import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { YUBIKEY_5_NFC_AAGUID } from "@obsidion/core/constants"
import {
  credentialIdToMetadata,
  devicePasskeyFacts,
  memoryBackend,
  memoryStore,
  openDatabase,
  recoverySecret,
  registrationRecoveryEntries,
} from "@obsidion/front-core/headless"
import { openAccountRecord, RecoveryEntryKind, recoveryKey } from "@obsidion/sdk"
import { recordedFacts } from "@obsidion/wallet-features/flows/identity/passkeyAccount"
import { afterEach, describe, expect, it, vi } from "vitest"
import { bootWallet } from "../src/app/boot"
import { multiPasskeyOf, readEngineConfig, splitBillOf } from "../src/app/config"
import { PROTOCOL } from "../src/app/engine"
import {
  nativeHold,
  nativeHost,
  nativeKeeper,
  nativeRelease,
  nativePhoneKey,
  nativeSign,
  nativeStoreKey,
  isPhoneKeyUnavailable,
} from "../src/platform/host"
import {
  mobilePlatform,
  signUpPasskeys,
  type MobilePlatformDeps,
} from "../src/platform/mobilePlatform"
import { secondKeyMap } from "../src/platform/secondKey"
import { pageUsage } from "../src/platform/usage"
import { markWalletOpened } from "../src/platform/walletStore"
import type { EngineState, KeptAccount } from "../src/protocol"

describe("engine config", () => {
  it("names the sandbox when the build names no network, and drops empty settings", () => {
    const empty = { VITE_NETWORK: "", VITE_L1_RPC_URL: "", VITE_NODE_API_KEY: "" }
    expect(readEngineConfig(empty)).toEqual({ network: "sandbox" })
  })

  it("takes the usage proxy without its trailing slash", () => {
    const env = { VITE_ZKMONEY_API_URL: "https://wallet.dev.zk.money/svc/usage/" }
    expect(readEngineConfig(env).usageUrl).toBe("https://wallet.dev.zk.money/svc/usage")
  })

  it("offers the multi-passkey flow in every build but one for production's passkeys", () => {
    expect(multiPasskeyOf({ VITE_PASSKEY_ENVIRONMENT: "production" })).toBe(false)
    expect(multiPasskeyOf({ VITE_PASSKEY_ENVIRONMENT: "dev" })).toBe(true)
    expect(multiPasskeyOf({})).toBe(true)
  })

  it("reads split links in every build but one for production's passkeys", () => {
    expect(splitBillOf({ VITE_PASSKEY_ENVIRONMENT: "production" })).toBe(false)
    expect(splitBillOf({ VITE_PASSKEY_ENVIRONMENT: "dev" })).toBe(true)
    expect(splitBillOf({})).toBe(true)
  })

  it("offers it in the page the staging app bundles, and not in production's", () => {
    const workflow = readFileSync(
      new URL("../../../.github/workflows/mobile-eas.yml", import.meta.url),
      "utf8",
    )
    /** The passkey environment the release workflow builds `variant`'s page with. */
    const environment = (variant: string) => {
      const start = workflow.indexOf(`- name: Build the page for ${variant}`)
      const step = workflow.slice(start, workflow.indexOf("- name:", start + 1))
      return step.match(/VITE_PASSKEY_ENVIRONMENT: (\S+)/)?.[1]
    }
    expect([environment("staging"), environment("production")]).toEqual(["dev", "production"])
    expect(multiPasskeyOf({ VITE_PASSKEY_ENVIRONMENT: environment("staging") })).toBe(true)
    expect(multiPasskeyOf({ VITE_PASSKEY_ENVIRONMENT: environment("production") })).toBe(false)
    expect(splitBillOf({ VITE_PASSKEY_ENVIRONMENT: environment("staging") })).toBe(true)
    expect(splitBillOf({ VITE_PASSKEY_ENVIRONMENT: environment("production") })).toBe(false)
  })
})

describe("the page's platform", () => {
  it("gives a sign-up's registration the second key its map names, for that account alone", () => {
    const platform = mobilePlatform({ network: "testnet" } as MobilePlatformDeps)
    const address = "0x0f5d0c2a5e7f6b0d1c4a9e8b7f3d2c1b0a9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c"
    const other = "0x1f5d0c2a5e7f6b0d1c4a9e8b7f3d2c1b0a9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c"
    const second = {
      pubkeyHex: "cd".repeat(64),
      credentialId: "0x01" as const,
      envelope: "0x02" as const,
      pointer: "0x03" as const,
    }
    const map = secondKeyMap(second, address)
    const { accountBackupFor } = platform.identityMap
    expect(accountBackupFor(map, "zk.money", address.toUpperCase())).toEqual(second)
    expect(accountBackupFor(map, "zk.money", other)).toBeUndefined()
    expect(accountBackupFor(null, "zk.money", address)).toBeUndefined()
  })

  const key = { qx: `0x${"1".repeat(64)}` as const, qy: `0x${"2".repeat(64)}` as const }
  /** A sign-up's creation of the passkey holding `key`, as passkey-web reports it. */
  const creation = (
    created: { aaguid?: string; backupEligible?: boolean },
    securityKey: boolean,
  ) => ({
    created: {
      credentialId: "c2lnbnVw",
      pubkey: Buffer.from(`${key.qx.slice(2)}${key.qy.slice(2)}`, "hex"),
      transports: undefined,
      userHandle: new Uint8Array(16),
      ...created,
    },
    securityKey,
  })
  const pageWith = (signUps: ReturnType<typeof signUpPasskeys>) => ({
    platform: mobilePlatform({
      network: "testnet",
      signUps,
    } as Partial<MobilePlatformDeps> as MobilePlatformDeps),
  })

  it("names only the passkey a sign-up here made, so a sign-in's account records nothing new", () => {
    const signUps = signUpPasskeys()
    const device = memoryStore({ passkeyMap: null })
    expect(devicePasskeyFacts(pageWith(signUps), device, key)).toBeUndefined()
    signUps.keep(creation({ aaguid: YUBIKEY_5_NFC_AAGUID, backupEligible: false }, true))
    const other = { ...key, qy: `0x${"3".repeat(64)}` as const }
    expect(devicePasskeyFacts(pageWith(signUps), device, other)).toBeUndefined()
  })

  it.each([
    {
      made: "a security key",
      creation: creation({ aaguid: YUBIKEY_5_NFC_AAGUID, backupEligible: false }, true),
      read: {
        authenticatorType: "security-key",
        prfAaguid: YUBIKEY_5_NFC_AAGUID,
        securityKey: true,
        backupEligible: false,
      },
    },
    {
      made: "the phone's own manager, which named no provider",
      creation: creation({ backupEligible: true }, false),
      read: { authenticatorType: "platform", backupEligible: true },
    },
  ])("a sign-up's record reads on the web's sign-in as made on $made", async (made) => {
    const signUps = signUpPasskeys()
    signUps.keep(made.creation)
    const page = pageWith(signUps)
    const msk = new Fr(7n)
    const entries = await registrationRecoveryEntries({
      masterSecret: msk,
      record: { tag: "ada", nameHash: `0x${"ab".repeat(32)}`, fee: "0", startTime: 1 },
      env: { factory: "0x00000000000000000000000000000000000000fa", rollupVersion: 1n },
      keys: [{ key, metadata: credentialIdToMetadata(made.creation.created.credentialId) }],
      facts: (installed) => devicePasskeyFacts(page, memoryStore({ passkeyMap: null }), installed),
      salt: `0x${"11".repeat(32)}`,
    })
    const sealed = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(msk))
    const record = openAccountRecord(
      sealed,
      entries.filter((entry) => entry.tag.equals(sealed.tag)).map((entry) => entry.payload),
    )
    expect(recordedFacts(record?.keys[0]?.facts)).toEqual(made.read)
  })
})

describe("wallet boot", () => {
  it("refuses to open the page's data without the app's store key, off the sandbox", async () => {
    const config = { network: "testnet", profileUrl: "https://config.test/profile.json" }
    const page = { now: Date.now, payment: { hear: () => {} } } as never
    await expect(bootWallet(config, page, {})).rejects.toMatchObject({ code: "config.invalid" })
  })
})

describe("native host", () => {
  it("is absent in a plain browser", () => {
    expect(nativeHost({})).toBeUndefined()
    expect(nativeHold({})).toBeUndefined()
  })

  it("tells the app when the page's work begins and when the last of it ends", () => {
    const posted: unknown[] = []
    const zkmEngine = { postMessage: (message: unknown) => Promise.resolve(posted.push(message)) }
    const hold = nativeHold({ webkit: { messageHandlers: { zkmEngine } } })!
    hold(true)
    hold(false)
    expect(posted).toEqual([
      { kind: "work", body: "start" },
      { kind: "work", body: "end" },
    ])
  })

  it("posts each state to the app's handler as JSON text", () => {
    const posted: { kind: string; body: string }[] = []
    const zkmEngine = {
      postMessage: (message: unknown) =>
        Promise.resolve(posted.push(message as (typeof posted)[0])),
    }
    const state: EngineState = {
      protocol: PROTOCOL,
      build: "b",
      network: "sandbox",
      wallet: "loading",
      threads: false,
      prover: "wasm",
      prefs: { hideBalances: false, biometricUnlock: true },
    }
    nativeHost({ webkit: { messageHandlers: { zkmEngine } } })!(state)
    expect(posted.map(({ kind, body }) => ({ kind, state: JSON.parse(body) }))).toEqual([
      { kind: "state", state },
    ])
  })
})

describe("native signer", () => {
  const SIGNATURE = { authenticatorData: "aa", clientDataJSON: "7b7d", signature: "30" }
  const asked = (reply: string) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(reply)),
    }
    return { posted, sign: nativeSign({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeSign({})).toBeUndefined()
  })

  it.each([
    { name: "the passkey's signature", reply: JSON.stringify(SIGNATURE), answer: SIGNATURE },
    { name: "nothing when the sheet was closed", reply: "null", answer: undefined },
  ])("sends the app the hash as hex and gives back $name", async ({ reply, answer }) => {
    const { posted, sign } = asked(reply)
    expect(await sign(new Uint8Array([0, 255, 16]))).toEqual(answer)
    expect(posted).toEqual([{ kind: "sign", body: "00ff10" }])
  })
})

describe("native phone key", () => {
  /** An account's slot. */
  const SLOT = "ab".repeat(16)
  const asked = (reply: string) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(reply)),
    }
    return { posted, phoneKey: nativePhoneKey({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativePhoneKey({})).toBeUndefined()
  })

  it("asks the app to delete the key it made", async () => {
    const { posted, phoneKey } = asked("null")
    await phoneKey.forget()
    expect(posted).toEqual([{ kind: "forgetPhoneKey" }])
  })

  it("reads the key's state, and refuses a reply that holds none", async () => {
    const ready = { state: "ready", credentialId: "id", pubkey: "cd".repeat(64) }
    const { posted, phoneKey } = asked(JSON.stringify(ready))
    expect(await phoneKey.state(SLOT)).toEqual(ready)
    expect(posted).toEqual([{ kind: "phoneKey", body: SLOT }])
    await expect(asked("null").phoneKey.state(SLOT)).rejects.toMatchObject({ code: "invariant" })
  })

  it.each([
    {
      name: "the made key",
      reply: JSON.stringify({ credentialId: "id" }),
      answer: { credentialId: "id" },
    },
    { name: "nothing when the prompt was closed", reply: "null", answer: undefined },
  ])("asks the app to make a key and gives back $name", async ({ reply, answer }) => {
    const { posted, phoneKey } = asked(reply)
    expect(await phoneKey.make(SLOT)).toEqual(answer)
    expect(posted).toEqual([{ kind: "makePhoneKey", body: SLOT }])
  })

  it("sends the app the slot whose key signs, and the hash as hex", async () => {
    const signature = { authenticatorData: "aa", clientDataJSON: "7b7d", signature: "30" }
    const { posted, phoneKey } = asked(JSON.stringify(signature))
    expect(await phoneKey.sign(SLOT, new Uint8Array([0, 255, 16]))).toEqual(signature)
    expect(posted).toEqual([
      { kind: "signPhoneKey", body: JSON.stringify({ slot: SLOT, hash: "00ff10" }) },
    ])
  })

  it("throws the phone key's unavailable error when the phone can't approve the key now", async () => {
    const { phoneKey } = asked(JSON.stringify({ unavailable: true }))
    const failed = await phoneKey.sign(SLOT, new Uint8Array([1])).catch((e: unknown) => e)
    expect(isPhoneKeyUnavailable(failed)).toBe(true)
  })
})

describe("native store key", () => {
  const KEY = "00".repeat(31) + "ff"
  const asked = (reply: unknown) => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(reply)),
    }
    return { posted, key: nativeStoreKey({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeStoreKey({})).toBeUndefined()
  })

  it("reads the app's key as 32 bytes", async () => {
    const { posted, key } = asked(KEY)
    expect(Buffer.from(await key.read()).toString("hex")).toBe(KEY)
    expect(posted).toEqual([{ kind: "storeKey" }])
  })

  it.each([
    { name: "a short key", reply: "ff".repeat(31) },
    { name: "text that is not hex", reply: "zz".repeat(32) },
    { name: "no text", reply: null },
  ])("refuses $name", async ({ reply }) => {
    await expect(asked(reply).key.read()).rejects.toMatchObject({ code: "invariant" })
  })

  it("asks the app to forget its key", async () => {
    const { posted, key } = asked(null)
    await key.forget()
    expect(posted).toEqual([{ kind: "forgetStoreKey" }])
  })
})

describe("app release", () => {
  const answering = (reply: unknown) => ({
    webkit: { messageHandlers: { zkmEngine: { postMessage: () => Promise.resolve(reply) } } },
  })

  it("is absent in a plain browser", () => {
    expect(nativeRelease({})).toBeUndefined()
  })

  it("reads the platform, version and build the app answers", async () => {
    const reply = '{"platform":"android","version":"1.0.0","build":"29411520"}'
    await expect(nativeRelease(answering(reply))!()).resolves.toEqual({
      platform: "android",
      version: "1.0.0",
      build: "29411520",
    })
  })

  it.each([
    '{"platform":"web","version":"1.0.0","build":"1"}',
    '{"platform":"ios","version":"1.0","build":"1"}',
    '{"platform":"ios","version":"1.0.0","build":"1a"}',
    '{"platform":"ios","version":"1.0.0"}',
  ])("refuses %s", async (reply) => {
    await expect(nativeRelease(answering(reply))!()).rejects.toMatchObject({ code: "invariant" })
  })
})

describe("page usage", () => {
  const USAGE = "https://usage.test/svc/usage"
  const RELEASE = { platform: "ios", version: "1.0.0", build: "202611271200" } as const
  const storage = () => {
    const kept = new Map<string, string>()
    return {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    }
  }
  /** Each body the page posted, with its URL and body type. */
  const sent: { url: string; type: unknown; body: Record<string, unknown> }[] = []
  afterEach(() => {
    sent.length = 0
    vi.unstubAllGlobals()
  })
  const capture = () =>
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      sent.push({
        url,
        type: (init.headers as Record<string, string>)["content-type"],
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      })
      return Promise.resolve(new Response(null, { status: 201 }))
    })

  it("names the app's platform and its version and build, as a body that never preflights", () => {
    capture()
    const usage = pageUsage(USAGE, RELEASE, storage())
    usage.bindConsent(() => true)
    usage.event("wallet_opened", {})
    usage.signupEvent("landing_viewed", { page: "home" })
    expect(sent).toEqual([
      {
        url: `${USAGE}/events`,
        type: "text/plain",
        body: expect.objectContaining({ platform: "ios", app_version: "1.0.0+202611271200" }),
      },
      {
        url: `${USAGE}/events`,
        type: "text/plain",
        body: expect.objectContaining({ platform: "ios", app_version: "1.0.0+202611271200" }),
      },
    ])
  })

  it.each([
    { name: "a development build", url: undefined, release: RELEASE },
    { name: "a plain browser", url: USAGE, release: undefined },
  ])("sends nothing from $name", async ({ url, release }) => {
    capture()
    const usage = pageUsage(url, release, storage())
    usage.bindConsent(() => true)
    usage.event("wallet_opened", {})
    usage.signupEvent("landing_viewed", { page: "home" })
    await expect(
      usage.report({ title: "t", message: "m", origin: "zkm-engine://app" }),
    ).resolves.toBe(false)
    expect(sent).toEqual([])
  })
})

describe("wallet opened mark", () => {
  it("saves each day once", async () => {
    const db = openDatabase(memoryBackend())
    expect(await markWalletOpened(db, "2026-11-27")).toBe(true)
    expect(await markWalletOpened(db, "2026-11-27")).toBe(false)
    expect(await markWalletOpened(db, "2026-11-28")).toBe(true)
  })
})

describe("native keeper", () => {
  const KEPT: KeptAccount = {
    version: 1,
    msk: `0x${"0a".repeat(32)}`,
    address: `0x${"1f".repeat(32)}`,
    pubkeyHex: "ab".repeat(64),
    passkeys: ["ab".repeat(64)],
    tag: "ada",
    credentialId: "id",
  }
  const asked = () => {
    const posted: unknown[] = []
    const zkmEngine = {
      postMessage: (message: unknown) => (posted.push(message), Promise.resolve(null)),
    }
    return { posted, keeper: nativeKeeper({ webkit: { messageHandlers: { zkmEngine } } })! }
  }

  it("is absent in a plain browser", () => {
    expect(nativeKeeper({})).toBeUndefined()
  })

  it("hands the account to the app as JSON text, and asks it to forget the account", async () => {
    const { posted, keeper } = asked()
    await keeper.keep(KEPT)
    await keeper.forget()
    expect(posted).toEqual([
      { kind: "keepAccount", body: JSON.stringify(KEPT) },
      { kind: "forgetAccount" },
    ])
  })

  it("rejects when the app keeps none", async () => {
    const refused = new Error("the phone has no screen lock")
    const zkmEngine = { postMessage: () => Promise.reject(refused) }
    const keeper = nativeKeeper({ webkit: { messageHandlers: { zkmEngine } } })!
    await expect(keeper.keep(KEPT)).rejects.toBe(refused)
  })
})
