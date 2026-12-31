// @vitest-environment node
// Who pays a send on the phone: front-core's fee-payer rule over the Session's record of the account.
import {
  createKeyedTurn,
  memoryBackend,
  openDatabase,
  previousRootKey,
  sponsorAccounts,
  type Database,
} from "@obsidion/front-core/headless"
import { ObsidionAccount, type AlphaAuthProvider } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { holdsOtherAccount } from "../src/app/account"
import { mobileAuth } from "../src/app/session"

const ROOT = "aa".repeat(64)
const BACKUP = "bb".repeat(64)
const ONE_KEY: Record<string, string> = { [ROOT]: "0xa", [BACKUP]: "0xb" }
const TWO_KEY = "0xab"
const FPC = "0x" + "0F".repeat(32)
const sponsor = { fpcAddress: { toString: () => FPC } } as never

const addressOf = (keys: readonly string[]) => (keys.length > 1 ? TWO_KEY : ONE_KEY[keys[0]!]!)
const account = (at: string): ObsidionAccount =>
  Object.assign(Object.create(ObsidionAccount.prototype), {
    getAddress: () => ({ toString: () => at }),
  })
const signer = (passkeys: readonly string[]) =>
  ({
    passkeys,
    getPubkeys: async () => [
      Buffer.from(ROOT.slice(0, 64), "hex"),
      Buffer.from(ROOT.slice(64), "hex"),
    ],
  } as unknown as AlphaAuthProvider & { passkeys: readonly string[] })

/** A phone signed in with the root passkey of an account over `passkeys`, on `database`. */
function phone(passkeys: readonly string[], opts: { subscribed: string[]; database?: Database }) {
  const database = opts.database ?? openDatabase(memoryBackend())
  const address = addressOf(passkeys)
  const signerOver = vi.fn(signer)
  const keys = { secretKey: "msk", authProvider: signer(passkeys) } as never
  const auth = mobileAuth({
    database,
    namespace: { prefix: `activity/${address}/`, home: address },
    address,
    keys,
    passkey: { credentialId: "cred-root", pubkeyHex: ROOT, passkeys },
    signerOver,
  })
  const held = new Map([[address, account(address)]])
  const registered: string[] = []
  const wallet = {
    deriveAccountAddress: async (_: unknown, set: string[]) => ({ toString: () => addressOf(set) }),
    getAccountFromAddress: async (at: { toString(): string }) => {
      const found = held.get(at.toString())
      if (!found) throw new Error("Account not found")
      return found
    },
    createObsidionAccount: async (_: unknown, provider: { passkeys: readonly string[] }) => {
      const at = addressOf(provider.passkeys)
      registered.push(at)
      held.set(at, account(at))
      return held.get(at)!
    },
  } as never
  const holdsSubscription = vi.fn(async (a: ObsidionAccount) =>
    opts.subscribed.includes(a.getAddress().toString()),
  )
  const pay = () =>
    sponsorAccounts(
      {
        wallet,
        session: auth,
        registering: createKeyedTurn(),
        holdsSubscription,
      },
      held.get(address)!,
      sponsor,
    )
  return { database, auth, address, pay, signerOver, holdsSubscription, registered }
}

describe("a send's fee payer", () => {
  it("pays a two-key account's sends through the one-key account that subscribed", async () => {
    const first = phone([ROOT, BACKUP], { subscribed: ["0xa"] })

    const paid = await first.pay()

    expect(paid.payer.getAddress().toString()).toBe("0xa")
    expect(paid.acting.getAddress().toString()).toBe(TWO_KEY)
    expect(first.registered).toContain("0xa")
    expect(first.signerOver).toHaveBeenCalledWith([ROOT])
    const later = phone([ROOT, BACKUP], { subscribed: ["0xa"], database: first.database })
    expect((await later.auth.accountRecord(TWO_KEY))?.feePayer).toEqual({
      [FPC.toLowerCase()]: { address: "0xa", passkey: ROOT },
    })
    expect((await later.pay()).payer.getAddress().toString()).toBe("0xa")
    expect(later.holdsSubscription).not.toHaveBeenCalled()
  })

  it("lets a one-key account pay for itself and records nothing", async () => {
    const solo = phone([ROOT], { subscribed: ["0xa"] })

    const paid = await solo.pay()

    expect(paid.payer).toBe(paid.acting)
    expect(paid.payer.getAddress().toString()).toBe("0xa")
    expect(solo.registered).toEqual([])
    expect(solo.signerOver).not.toHaveBeenCalled()
    expect((await solo.auth.accountRecord("0xa"))?.feePayer).toBeUndefined()
  })

  it("keeps a two-key account paying for itself once it subscribed", async () => {
    const own = phone([ROOT, BACKUP], { subscribed: [TWO_KEY, "0xa"] })

    const paid = await own.pay()

    expect(paid.payer).toBe(paid.acting)
    expect((await own.auth.accountRecord(TWO_KEY))?.feePayer).toBeUndefined()
  })

  it("lets only the passkey that signed in sign", async () => {
    const { auth } = phone([ROOT, BACKUP], { subscribed: [] })

    await expect(async () =>
      auth.providerFor({ credentialId: "cred-backup", pubkeyHex: BACKUP, passkeys: [BACKUP] }),
    ).rejects.toMatchObject({ code: "invariant" })
  })

  it("keeps no record of another account", async () => {
    const { auth } = phone([ROOT, BACKUP], { subscribed: [] })

    expect(await auth.accountRecord("0xc")).toBeUndefined()
  })
})

describe("the account record's root", () => {
  /** The record of a two-key account the root passkey, or with `backup` the backup one, signed in. */
  const recordOf = (backup?: true) =>
    mobileAuth({
      database: openDatabase(memoryBackend()),
      namespace: { prefix: `activity/${TWO_KEY}/`, home: TWO_KEY },
      address: TWO_KEY,
      keys: { secretKey: "msk", authProvider: signer([ROOT, BACKUP]) } as never,
      passkey: backup
        ? { credentialId: "cred-backup", pubkeyHex: BACKUP, passkeys: [ROOT, BACKUP], backup }
        : { credentialId: "cred-root", pubkeyHex: ROOT, passkeys: [ROOT, BACKUP] },
      signerOver: signer,
    }).accountRecord(TWO_KEY)

  it("names the sign-up passkey the root", async () => {
    const record = await recordOf()

    expect(record).toMatchObject({ pubkey: ROOT, isMskRoot: true })
    expect(previousRootKey(record!)).toBe(ROOT)
  })

  it("names a backup's sign-in a backup, so the root stays the sign-up passkey", async () => {
    const record = await recordOf(true)

    expect(record).toMatchObject({ pubkey: BACKUP, isMskRoot: false })
    expect(previousRootKey(record!)).toBe(ROOT)
  })
})

describe("holdsOtherAccount", () => {
  const found = (passkeys: readonly string[]) => ({
    msk: "msk" as never,
    address: addressOf(passkeys),
    passkeys,
  })
  const derive = async (_: unknown, set: readonly string[]) => addressOf(set)

  it("counts a two-key account's own one-key accounts as its own", async () => {
    expect(await holdsOtherAccount([TWO_KEY, "0xA"], found([ROOT, BACKUP]), derive)).toBe(false)
  })

  it("finds an account the keys do not derive", async () => {
    expect(await holdsOtherAccount([TWO_KEY, "0xc"], found([ROOT, BACKUP]), derive)).toBe(true)
  })

  it("finds any other account next to a one-key account", async () => {
    expect(await holdsOtherAccount(["0xa", TWO_KEY], found([ROOT]), derive)).toBe(true)
    expect(await holdsOtherAccount(["0xa"], found([ROOT]), derive)).toBe(false)
  })
})
