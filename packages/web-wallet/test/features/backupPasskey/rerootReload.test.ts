/**
 * A reload at any point in a backup re-root keeps the session: the cached key's check needs the
 * session's record and the saved account to name the same address, and the re-root saves the two
 * in one write once the two-key account is built. A sign-out during it saves nothing.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAccountRecord, readIdentity } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { afterEach, describe, expect, it } from "vitest"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import {
  rerootSession,
  saveRerootedAccount,
} from "../../../src/features/backupPasskey/backupPasskeyRuntime"
import {
  rerootToPasskeySet,
  type RerootDeps,
} from "../../../src/features/backupPasskey/rerootToPasskeySet"
import { signOut } from "../../../src/features/identity/signOut"
import { SessionChangedError } from "../../../src/platform/auth/sessionErrors"
import type {
  StoredAccountSnapshot,
  WebAlphaAuthService,
} from "../../../src/platform/auth/WebAlphaAuthService"
import { DEVICE_KEYS } from "../../../src/platform/storage/deviceKeys"
import { saveIdentity } from "../../../src/session/account"
import {
  activeNamespace,
  closeSession,
  switchSession,
  type Session,
} from "../../../src/session/session"
import { TWO_KEY, signedRecord, word } from "../../support/backupAdd"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { testAuth, testCore, testPage } from "../../support/page"

const dbs = testWalletDbs()
const ACCOUNT_KEY = "acct/account/current"
const ONE_KEY = word(0x1a)
const ROOT = "aa".repeat(64)
const CRED = "root-credential"
const msk = Fr.random()

const derive = async (_msk: Fr, passkeys: readonly string[]) =>
  passkeys.length === 2 ? TWO_KEY : ONE_KEY

/** The committed account's namespace on this page's database. */
const namespaceDb = () => testCore().database.scoped(activeNamespace(testCore().device).prefix)

async function storedAccount(): Promise<StoredAccountSnapshot | null> {
  const account = await createAccountRecord({ db: namespaceDb() }).get()
  const signer = account?.signKeyConfig.webauthnData
  if (!account || !signer) return null
  return { kind: "webauthn", ...signer, address: account.completeAddress.replace(/:complete$/, "") }
}

const twoKeyAccount = {
  getAddress: () => ({ toString: () => TWO_KEY }),
  getCompleteAddress: () => ({ toString: () => `${TWO_KEY}:complete` }),
} as unknown as ObsidionAccount

const service = () => {
  const auth = testAuth()
  auth.setAddressDeriver(derive)
  auth.setAccountReader(storedAccount)
  return auth
}

/** A one-key session as a sign-in leaves it: the key cached, the record, account and identity saved. */
async function signedIn() {
  const auth = service()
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
  const page = testPage(auth)
  const session = switchSession(activeNamespace(page.device), pageSessionDeps(page))
  await session.accountRecord!.apply({
    type: "saved",
    completeAddress: `${ONE_KEY}:complete`,
    signer: { credentialId: CRED, pubkey: ROOT },
  })
  await saveIdentity(page, { handle: "alice", address: ONE_KEY, claimedAt: 1 })
  return { auth, session }
}

/** A held step: `reached` resolves when the re-root gets there; it waits for `release`. */
function gate() {
  let reach!: () => void
  let release!: () => void
  const reached = new Promise<void>((resolve) => (reach = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  return { reached, release, pass: () => (reach(), released) }
}

/** The re-root's dependencies as the runtime wires them, with the build and the commit held. */
function rerootDeps(auth: WebAlphaAuthService, session: Session) {
  const build = gate()
  const commit = gate()
  const signedIn = () => session.device.get().credentialId === CRED
  const deps: RerootDeps = {
    derive: (set) => derive(msk, set),
    root: { credentialId: CRED, pubkeyHex: ROOT },
    rootRecord: () => auth.accountRecord(ONE_KEY),
    session: () => rerootSession(auth, signedIn),
    providerFor: (set) => auth.providerFor({ credentialId: CRED, pubkeyHex: ROOT, passkeys: set }),
    account: async () => {
      await build.pass()
      return twoKeyAccount
    },
    persist: (account, records) =>
      saveRerootedAccount(session, account, records, { credentialId: CRED, pubkey: ROOT }),
    commit: async (authProvider) => {
      await commit.pass()
      const generation = await auth.commitSecret({ secretKey: msk, authProvider }, signedIn)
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
  if (!(await page.sessionKeys())) return undefined
  const account = await storedAccount()
  const address = await page.sessionAddress()
  expect(account?.kind === "webauthn" && account.address).toBe(address)
  return address
}

const identityAddress = async () => (await readIdentity(namespaceDb()))?.address

/** The keys of every write saved from now on. */
function savedKeys(): string[] {
  const keys: string[] = []
  dbs.onApply = (_version, ops) => void keys.push(...ops.map(([key]) => key))
  return keys
}

const rerootWrite = (key: string) => key === DEVICE_KEYS.passkeyMap || key.endsWith(ACCOUNT_KEY)

afterEach(closeSession)

describe("a reload during a backup re-root", () => {
  it("keeps the one-key session while the two-key account builds, and the two-key one once saved", async () => {
    const { auth, session } = await signedIn()
    const { deps, build, commit } = rerootDeps(auth, session)
    const rerooted = rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {})

    await build.reached
    expect(await reload()).toBe(ONE_KEY)
    expect(await identityAddress()).toBe(ONE_KEY)

    build.release()
    await commit.reached
    expect(await reload()).toBe(TWO_KEY)

    commit.release()
    await rerooted
    expect(await reload()).toBe(TWO_KEY)
    expect(await identityAddress()).toBe(TWO_KEY)
    expect(testCore().device.get().credentialId).toBe(CRED)
  })

  it("saves both records and the account in one write, so one that never lands keeps the one-key session", async () => {
    const { auth, session } = await signedIn()
    const failed: string[][] = []
    const unloaded = new Error("page unloaded")
    dbs.onApply = (_version, ops) => {
      if (!ops.some(([key]) => key.endsWith(ACCOUNT_KEY))) return
      failed.push(ops.map(([key]) => key))
      throw unloaded
    }
    const { deps, build } = rerootDeps(auth, session)
    build.release()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toBe(unloaded)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toContain(DEVICE_KEYS.passkeyMap)

    dbs.onApply = undefined
    expect(await reload()).toBe(ONE_KEY)
  })
})

describe("a sign-out during a backup re-root", () => {
  const signOutOf = (auth: WebAlphaAuthService) => signOut(testPage(auth), { localOnly: true })

  it("saves nothing when it lands while the two-key address derives", async () => {
    const { auth, session } = await signedIn()
    const { deps, build, commit } = rerootDeps(auth, session)
    build.release()
    commit.release()
    deps.derive = async (set) => {
      await signOutOf(auth)
      return derive(msk, set)
    }
    const saved = savedKeys()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toMatchObject({ code: "aborted" })
    expect(saved.filter(rerootWrite)).toEqual([])
  })

  it("saves nothing when it landed before the re-root began", async () => {
    const { auth, session } = await signedIn()
    const { deps, build, commit } = rerootDeps(auth, session)
    build.release()
    commit.release()
    await signOutOf(auth)
    const saved = savedKeys()

    await expect(
      rerootToPasskeySet(deps, signedRecord({ phase: "swept" }), async () => {}),
    ).rejects.toMatchObject({ code: "aborted" })
    expect(saved.filter(rerootWrite)).toEqual([])
  })
})
