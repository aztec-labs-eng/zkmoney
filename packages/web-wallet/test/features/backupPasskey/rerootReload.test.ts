/**
 * A reload at any point in a backup re-root keeps the session: the cached key's check needs the
 * session's record and the saved account to name the same address, and the re-root saves the two
 * in one transaction once the two-key account is built. A sign-out during it saves nothing.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AccountStorage } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  rerootSession,
  saveRerootedAccount,
} from "../../../src/features/backupPasskey/backupPasskeyRuntime"
import {
  rerootToPasskeySet,
  type RerootDeps,
} from "../../../src/features/backupPasskey/rerootToPasskeySet"
import { signOut } from "../../../src/features/identity/signOut"
import {
  loadWalletIdentity,
  saveWalletIdentity,
} from "../../../src/features/identity/walletIdentity"
import { SessionChangedError } from "../../../src/platform/auth/sessionErrors"
import {
  WebAlphaAuthService,
  type StoredAccountSnapshot,
} from "../../../src/platform/auth/WebAlphaAuthService"
import { getActiveCredentialId, readCachedMsk } from "../../../src/platform/storage/activeStorage"
import {
  PASSKEY_IDENTITY_MAP_KEY,
  WEB_STORAGE_PREFIX,
} from "../../../src/platform/storage/storageKeys"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"
import { TWO_KEY, signedRecord, word } from "../../support/backupAdd"
import { testWalletDbs } from "../../support/fakeWalletDb"

vi.mock("../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/env")>()),
  getConfig: () => ({
    rpId: "localhost",
    rpName: "zk.money",
    oxideProfile: { portal: `0x${"0e".repeat(20)}` },
  }),
}))

const dbs = testWalletDbs()
const MAP_KEY = WEB_STORAGE_PREFIX + PASSKEY_IDENTITY_MAP_KEY
const ACCOUNT_KEY = ".obsidion_accounts"
const ONE_KEY = word(0x1a)
const ROOT = "aa".repeat(64)
const CRED = "root-credential"
const msk = Fr.random()

const service = () => new WebAlphaAuthService({ storage: webStorage, rpId: "localhost" })
const derive = async (_msk: Fr, passkeys: readonly string[]) =>
  passkeys.length === 2 ? TWO_KEY : ONE_KEY

async function storedAccount(): Promise<StoredAccountSnapshot | null> {
  const account = await AccountStorage.get().getAccount()
  const passkey = account?.signKeyConfig.webauthnData
  if (!account || !passkey) return null
  return {
    kind: "webauthn",
    ...passkey,
    address: account.completeAddress.replace(/:complete$/, ""),
  }
}

const twoKeyAccount = {
  getAddress: () => ({ toString: () => TWO_KEY }),
  getCompleteAddress: () => ({ toString: () => `${TWO_KEY}:complete` }),
} as unknown as ObsidionAccount

/**
 * A one-key session as a sign-in leaves it: the key cached, the record, the account and the
 * identity saved.
 */
async function signedIn() {
  const auth = service()
  auth.setAddressDeriver(derive)
  auth.setAccountReader(storedAccount)
  await auth.commitSecret({
    secretKey: msk,
    authProvider: auth.providerFor({ credentialId: CRED, pubkeyHex: ROOT, passkeys: [ROOT] }),
  })
  await auth.recordRecoveryMetadata({
    credentialId: CRED,
    l2Address: ONE_KEY,
    pubkey: ROOT,
    isMskRoot: true,
    prfSlot: "first",
    authenticatorType: "platform",
  })
  await AccountStorage.get(webStorage).addWebauthnAccount("Account 1", `${ONE_KEY}:complete`, {
    credentialId: CRED,
    pubkey: ROOT,
  })
  await saveWalletIdentity({ handle: "alice", address: ONE_KEY, claimedAt: 1 })
  return auth
}

/** The app's sign-out, fencing `auth` as it fences the page's own service. */
async function signOutOf(auth: WebAlphaAuthService) {
  auth.lockOut()
  await signOut()
}

/** The keys of every write saved from now on. */
function savedKeys(): string[] {
  const keys: string[] = []
  dbs.onApply = (_version, ops) => void keys.push(...ops.map(([key]) => key))
  return keys
}

const rerootWrite = (key: string) => key === MAP_KEY || key.endsWith(ACCOUNT_KEY)

/** A held step: `reached` resolves when the re-root gets there; it waits for `release`. */
function gate() {
  let reach!: () => void
  let release!: () => void
  const reached = new Promise<void>((resolve) => (reach = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  return { reached, release, pass: () => (reach(), released) }
}

/** The re-root's dependencies as the runtime wires them, with the build and the commit held. */
function rerootDeps(auth: WebAlphaAuthService) {
  const build = gate()
  const commit = gate()
  const deps: RerootDeps = {
    derive: (set) => derive(msk, set),
    root: { credentialId: CRED, pubkeyHex: ROOT },
    rootRecord: () => auth.accountRecord(ONE_KEY),
    session: () => rerootSession(auth, CRED),
    providerFor: (set) => auth.providerFor({ credentialId: CRED, pubkeyHex: ROOT, passkeys: set }),
    account: async () => {
      await build.pass()
      return twoKeyAccount
    },
    persist: (account, records) =>
      saveRerootedAccount(auth, account, records, { credentialId: CRED, pubkey: ROOT }),
    commit: async (authProvider) => {
      await commit.pass()
      const generation = await auth.commitSecret(
        { secretKey: msk, authProvider },
        () => getActiveCredentialId() === CRED,
      )
      if (generation === false) throw new SessionChangedError()
      return () => auth.sessionHeld(generation)
    },
    switchAccount: () => {},
  }
  return { deps, build, commit }
}

/** What a reloaded page restores from what is saved: the session's address, if it kept one. */
async function reload(): Promise<string | undefined> {
  const page = service()
  page.setAddressDeriver(derive)
  page.setAccountReader(storedAccount)
  if (!(await page.sessionKeys())) return undefined
  const account = await storedAccount()
  const address = await page.sessionAddress()
  expect(account?.kind === "webauthn" && account.address).toBe(address)
  return address
}

beforeEach(() => {
  AccountStorage.get(webStorage)
})

afterEach(() => {
  localStorage.clear()
})

describe("a reload during a backup re-root", () => {
  it("keeps the one-key session while the two-key account builds, and the two-key one once saved", async () => {
    const auth = await signedIn()
    const { deps, build, commit } = rerootDeps(auth)
    const rerooted = rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {})

    await build.reached
    expect(await reload()).toBe(ONE_KEY)
    expect(loadWalletIdentity()?.address).toBe(ONE_KEY)

    build.release()
    await commit.reached
    expect(await reload()).toBe(TWO_KEY)

    commit.release()
    await rerooted
    expect(await reload()).toBe(TWO_KEY)
    expect(loadWalletIdentity()?.address).toBe(TWO_KEY)
    expect(getActiveCredentialId()).toBe(CRED)
    expect(readCachedMsk()?.credentialId).toBe(CRED)
  })

  it("saves both records and the account in one transaction, so one that never lands keeps the one-key session", async () => {
    const auth = await signedIn()
    const failed: string[][] = []
    dbs.onApply = (_version, ops) => {
      if (!ops.some(([key]) => key.endsWith(ACCOUNT_KEY))) return
      failed.push(ops.map(([key]) => key))
      throw new Error("page unloaded")
    }
    const { deps, build } = rerootDeps(auth)
    build.release()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toThrow("page unloaded")
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain(MAP_KEY)

    dbs.onApply = undefined
    expect(await reload()).toBe(ONE_KEY)
  })
})

describe("a sign-out during a backup re-root", () => {
  it("saves nothing when it lands while the two-key address derives", async () => {
    const auth = await signedIn()
    const { deps, build, commit } = rerootDeps(auth)
    build.release()
    commit.release()
    deps.derive = async (set) => {
      await signOutOf(auth)
      return derive(msk, set)
    }
    const saved = savedKeys()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toThrow("the session changed")
    expect(saved.filter(rerootWrite)).toEqual([])
  })

  it("saves nothing when it landed before the re-root began", async () => {
    const auth = await signedIn()
    const { deps, build, commit } = rerootDeps(auth)
    build.release()
    commit.release()
    await signOutOf(auth)
    const saved = savedKeys()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toThrow("the session changed")
    expect(saved.filter(rerootWrite)).toEqual([])
  })
})
