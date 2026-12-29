// @vitest-environment node
// A key's add moves the account to a key set: the page keeps the set's records in the namespace the
// account was opened in, and the set's signer becomes the Session's.
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  readIdentity,
  type Database,
} from "@obsidion/front-core/headless"
import type { AlphaAuthProvider, ObsidionWallet } from "@obsidion/sdk"
import {
  sessionRootKey,
  type BackupFlowSession,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import { describe, expect, it } from "vitest"
import { addRunsOn, addingKey, movedKept } from "../src/app/account"
import { accountSigner } from "../src/app/phoneKey"
import { mobileAuth } from "../src/app/session"
import type { PhoneKeyHost } from "../src/platform/host"
import type { KeptAccount } from "../src/protocol"
import {
  accountPrefix,
  homeOf,
  mobilePlatform,
  type MobilePlatformDeps,
} from "../src/platform/mobilePlatform"

const ROOT = "aa".repeat(64)
const BACKUP = "bb".repeat(64)
const ONE_KEY = "0x0a"
const TWO_KEY = "0x0AB"

const signer = (passkeys: readonly string[]) => ({ passkeys } as unknown as AlphaAuthProvider)
const msk = "msk" as never

/** The auth of a phone signed in with the root passkey of the one-key account. */
function signedIn(database: Database = openDatabase(memoryBackend())) {
  const auth = mobileAuth({
    database,
    namespace: { prefix: accountPrefix(ONE_KEY), home: ONE_KEY },
    address: ONE_KEY,
    keys: { secretKey: msk, authProvider: signer([ROOT]) },
    passkey: { credentialId: "cred-root", pubkeyHex: ROOT, passkeys: [ROOT] },
    signerOver: signer,
  })
  return { database, auth }
}

/** The records a re-root saves for the two-key set, as the shared flow stages them. */
const setRecords = [
  {
    credentialId: "cred-root",
    l2Address: TWO_KEY,
    pubkey: ROOT,
    isMskRoot: true,
    passkeySet: [ROOT, BACKUP],
  },
  {
    credentialId: "cred-backup",
    l2Address: TWO_KEY,
    pubkey: BACKUP,
    isMskRoot: false,
    passkeySet: [ROOT, BACKUP],
  },
]

describe("a re-root's records", () => {
  it("keep the namespace the account was opened in for the key set's address", async () => {
    const { database, auth } = signedIn()
    expect(await homeOf(database, TWO_KEY)).toBe(TWO_KEY)

    await database.write((w) => auth.stageRecoveryMetadata(w, setRecords))

    expect(await homeOf(database, TWO_KEY)).toBe(ONE_KEY)
    expect(await homeOf(database, TWO_KEY.toLowerCase())).toBe(ONE_KEY)
    expect(await homeOf(database, ONE_KEY)).toBe(ONE_KEY)
  })

  it("answer the key set's record of the passkey that signed in, beside the account's own", async () => {
    const { database, auth } = signedIn()
    expect(await auth.accountRecord(TWO_KEY)).toBeUndefined()

    await database.write((w) => auth.stageRecoveryMetadata(w, setRecords))

    expect(await auth.accountRecord(TWO_KEY)).toEqual(setRecords[0])
    expect(await auth.accountRecord(ONE_KEY)).toMatchObject({
      credentialId: "cred-root",
      l2Address: ONE_KEY,
      passkeySet: [ROOT],
    })
  })
})

describe("a re-root's commit", () => {
  it("makes the set's signer the Session's, and holds the Session until it closes", async () => {
    const { auth } = signedIn()
    const set = signer([ROOT, BACKUP])
    const holds = auth.holdsSession("cred-root")

    const generation = await auth.commitSecret({ secretKey: msk, authProvider: set }, () => true)

    expect(generation).not.toBe(false)
    expect((await auth.sessionKeys())?.authProvider).toBe(set)
    expect(auth.sessionHeld(generation as number)).toBe(true)
    expect(holds()).toBe(true)
    expect(auth.holdsSession("cred-backup")()).toBe(false)

    auth.end()

    expect(auth.sessionHeld(generation as number)).toBe(false)
    expect(holds()).toBe(false)
    expect(await auth.commitSecret({ secretKey: msk, authProvider: set }, () => true)).toBe(false)
  })

  it("saves nothing once the Session lost its ownership", async () => {
    const { auth } = signedIn()
    const before = await auth.sessionKeys()
    const set = signer([ROOT, BACKUP])

    expect(await auth.commitSecret({ secretKey: msk, authProvider: set }, () => false)).toBe(false)
    expect(await auth.sessionKeys()).toBe(before)
  })
})

describe("the keys a key's add runs on", () => {
  const PHONE = "cc".repeat(64)
  const never = async () => undefined
  /** This phone's phone key, which can sign. */
  const phoneKey = {
    state: async () => ({ state: "ready", pubkey: PHONE }),
    sign: never,
  } as unknown as PhoneKeyHost
  const wallet = { createObsidionAccount: async () => ({}) } as unknown as ObsidionWallet
  /** A phone signed in with the root passkey of an account over `passkeys`, its add running while `adding()`. */
  const opened = (passkeys: readonly string[], adding: () => boolean) => {
    const signerOver = (set: readonly string[]) =>
      accountSigner(
        set,
        { pubkey: ROOT, sign: never },
        { host: phoneKey, slot: "ab".repeat(16) },
        () => {},
        adding,
      )
    const auth = mobileAuth({
      database: openDatabase(memoryBackend()),
      namespace: { prefix: accountPrefix(ONE_KEY), home: ONE_KEY },
      address: ONE_KEY,
      keys: { secretKey: msk, authProvider: signerOver(passkeys) },
      passkey: { credentialId: "cred-root", pubkeyHex: ROOT, passkeys },
      signerOver,
    })
    return { auth, session: { auth } as BackupFlowSession }
  }
  const rootOf = async (session: BackupFlowSession) =>
    (await sessionRootKey(session, wallet)).rootPubkeyHex

  it("read the passkey that signed in as the root on the key set's account with the phone key", async () => {
    let adding = true
    const { session } = opened([ROOT, PHONE], () => adding)

    expect(await rootOf(session)).toBe(ROOT)
    adding = false
    expect(await rootOf(session)).toBe(PHONE)
  })

  it("read the passkey that signed in as the root once a re-root committed the phone key's set", async () => {
    const { auth, session } = opened([ROOT], () => true)
    const set = auth.providerFor({
      credentialId: "cred-root",
      pubkeyHex: ROOT,
      passkeys: [ROOT, PHONE],
    })

    expect(await rootOf(session)).toBe(ROOT)
    await auth.commitSecret({ secretKey: msk, authProvider: set }, () => true)

    expect((await auth.sessionKeys())?.authProvider).toBe(set)
    expect(await rootOf(session)).toBe(ROOT)
  })
})

describe("the identity a re-root moves", () => {
  it("stays in the namespace the account was opened in, with what the save stages beside it", async () => {
    const { database, auth } = signedIn()
    await database.write((w) => auth.stageRecoveryMetadata(w, setRecords))
    const platform = mobilePlatform({ network: "testnet" } as MobilePlatformDeps)
    const identity = { address: TWO_KEY, handle: "maya", claimedAt: 1 }

    await platform.session.saveIdentity({ database } as never, identity, async (w) =>
      w.put("mark", "moved"),
    )

    const home = database.scoped(accountPrefix(ONE_KEY))
    expect(await readIdentity(home)).toMatchObject(identity)
    expect(await home.get("mark")).toBe("moved")
    expect(await readIdentity(database.scoped(accountPrefix(TWO_KEY)))).toBeNull()
  })
})

describe("the kept account a re-root moves", () => {
  const kept: KeptAccount = {
    version: 1,
    msk: `0x${"0a".repeat(32)}`,
    address: ONE_KEY,
    pubkeyHex: ROOT,
    passkeys: [ROOT],
    tag: "maya",
    credentialId: "cred-root",
  }
  const rotation = (reroot?: { switched?: boolean }, address = TWO_KEY) =>
    ({ plan: { address }, backup: { pubkeyHex: BACKUP }, ...(reroot && { reroot }) } as never)

  it("moves to the key set once the rotation saved its switch", () => {
    expect(movedKept([rotation()], kept)).toBeNull()
    expect(movedKept([rotation({})], kept)).toBeNull()
    expect(movedKept([rotation({ switched: true })], kept)).toEqual({
      ...kept,
      address: TWO_KEY,
      passkeys: [ROOT, BACKUP],
    })
  })

  it("stays once the account is the key set's", () => {
    const moved = { ...kept, address: TWO_KEY.toLowerCase(), passkeys: [ROOT, BACKUP] }
    expect(movedKept([rotation({ switched: true })], moved)).toBeNull()
  })
})

describe("a key's add", () => {
  const record = (phase: string, over: object = {}) =>
    ({
      phase,
      rotation: { builtOver: { l2Address: ONE_KEY } },
      plan: { address: TWO_KEY },
      fundings: [],
      ...over,
    } as never)
  const saved = (...records: never[]) => ({ records, loaded: true, failed: false })
  const sent = { fundings: [{ attemptId: "a1" }] }

  it("runs on the account it moves from its funding until it ends", () => {
    for (const phase of ["funded", "swept", "installed", "rerooted", "moved"]) {
      expect(addingKey(saved(record(phase)), ONE_KEY)).toBe(true)
      expect(addingKey(saved(record(phase)), TWO_KEY.toLowerCase())).toBe(true)
    }
    expect(addingKey(saved(record("published", sent)), TWO_KEY)).toBe(true)
    expect(addingKey(saved(record("funded")), "0x0c")).toBe(false)
    for (const phase of ["done", "recovered", "conflict"])
      expect(addingKey(saved(record(phase)), TWO_KEY)).toBe(false)
  })

  it("runs on nothing before its funding goes out", () => {
    for (const phase of ["created", "signed", "published"])
      expect(addingKey(saved(record(phase, { rotation: undefined })), ONE_KEY)).toBe(false)
    expect(addingKey(saved(record("attention", { suspended: "signed" })), ONE_KEY)).toBe(false)
  })

  it("runs on the Session's account by its identity", () => {
    const session = (address: string | null, ...records: never[]) => ({
      identity: memoryStore(address === null ? { value: null } : { value: { address } }).readonly,
      backupRotations: { view: memoryStore(saved(...records)).readonly },
    })
    expect(addRunsOn(session(TWO_KEY, record("rerooted")))).toBe(true)
    expect(addRunsOn(session("0x0c", record("rerooted")))).toBe(false)
    expect(addRunsOn(session(null, record("rerooted")))).toBe(false)
    expect(addRunsOn({ ...session(TWO_KEY), backupRotations: null })).toBe(false)
  })

  it("still runs while it waits for the person, a done add with money left at its deposit address included", () => {
    for (const suspended of ["rerooted", "moved", "done"])
      expect(addingKey(saved(record("attention", { suspended })), TWO_KEY)).toBe(true)
  })

  it("runs on nothing while its records are unread", () => {
    expect(addingKey({ records: [], loaded: false, failed: false }, ONE_KEY)).toBe(false)
    expect(addingKey({ records: [record("funded")], loaded: true, failed: true }, ONE_KEY)).toBe(
      false,
    )
  })
})
