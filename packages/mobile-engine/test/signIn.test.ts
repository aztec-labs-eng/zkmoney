// Sign-in over a software passkey and an Ethereum that exists only in the tests.
import { randomBytes } from "node:crypto"
import { APPLE_ICLOUD_AAGUIDS, ONEPASSWORD_AAGUID, ZERO_AAGUID } from "@obsidion/core/constants"
import { credentialIdToMetadata, type OxideL1Reader } from "@obsidion/front-core/headless"
import { providerNameFor } from "@obsidion/passkey-web"
import type { AccountRecord } from "@obsidion/sdk"
import type { Address } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  byOpening,
  createdPasskey,
  listedPasskeys,
  phoneKeySignIn,
  signIn,
  type SignInChain,
} from "../src/app/signIn"
import {
  ENS_DOMAIN,
  FACTORY,
  NOT_VERIFIED,
  NOT_VERIFIED_DEVICE_BOUND,
  VERIFIED_AND_BACKED_UP,
  VERIFIED_DEVICE_BOUND,
  WEB_WALLET,
  accountOf,
  address,
  backedUpAccountOf,
  chain,
  deriveAddress,
  handleNaming,
  hex,
  passkey,
  type Passkey,
} from "./support/signInWorld"

describe("signIn", () => {
  it("finds the account the passkey's key is installed on, with its name", async () => {
    const key = passkey()
    const account = await accountOf(key)
    const found = await signIn(chain(account), key.assert())
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      passkeys: [key.pubkey],
      tag: "ada",
      name: expect.any(Function),
    })
  })

  it("signs in without a name when the account registered another than the passkey's", async () => {
    const key = passkey()
    const account = await accountOf(key, "bob")
    const found = await signIn(chain(account), key.assert())
    expect(found).toMatchObject({ address: account.l2Address })
    expect(found.tag).toBeUndefined()
  })

  it("names the account of a v5 passkey, whose handle is 32 random bytes, only by the tag typed for it", async () => {
    // The web wrote 32 random bytes as the handle until 2026-09-27, so a passkey made on v5 before
    // then carries no name, as @anothertest's. Its account moved to this rollup with its tag.
    const key = passkey({ handle: randomBytes(32) })
    const account = await accountOf(key, "anothertest")
    const found = await signIn(chain(account), key.assert())
    expect(found).toMatchObject({ address: account.l2Address })
    expect(found.tag).toBeUndefined()
    expect(found.name(" @AnotherTest ")).toBe("anothertest")
    expect(found.name(`anothertest.${ENS_DOMAIN}`)).toBe("anothertest")
    expect(found.name("ada")).toBeUndefined()
    expect(found.name("")).toBeUndefined()
  })

  it.each([
    {
      name: "an account whose record names another address",
      world: async (key: Passkey) => ({
        key,
        chain: chain({ ...(await accountOf(key)), l2Address: `0x${"cd".repeat(32)}` }),
      }),
      refusal: { code: "passkey.noWallet" },
    },
    {
      // The account is registered, so a name claim would give it a second name.
      name: "an account whose record moves between the key's pick and the name's read",
      world: async (key: Passkey) => {
        const full = chain(await accountOf(key))
        const reader = full.identity.reader
        let reads = 0
        const moving = Object.assign(Object.create(reader) as OxideL1Reader, {
          readUserRecord: async (registry: Address, a: Address) => {
            const record = await reader.readUserRecord(registry, a)
            return record && ++reads > 1 ? { ...record, l2Address: `0x${"cd".repeat(32)}` } : record
          },
        })
        return { key, chain: { ...full, identity: { ...full.identity, reader: moving } } }
      },
      refusal: { code: "identity.unverified" },
    },
    {
      name: "another passkey than the account's",
      world: async (key: Passkey) => ({ key: passkey(), chain: chain(await accountOf(key)) }),
      refusal: { code: "passkey.noWallet" },
    },
    {
      name: "a passkey that returns no PRF",
      world: async () => ({ key: passkey({ prf: false }), chain: chain() }),
      refusal: { code: "passkey.noPrf" },
    },
    {
      name: "a sign-up passkey on one device",
      world: async () => {
        const key = passkey({ flags: VERIFIED_DEVICE_BOUND })
        const metadata = { [key.pubkey]: credentialIdToMetadata(key.credentialId) }
        return { key, chain: chain({ ...(await accountOf(key)), metadata }) }
      },
      refusal: { code: "passkey.deviceBound" },
    },
    {
      name: "an answer without user verification",
      world: async () => ({ key: passkey({ flags: NOT_VERIFIED }), chain: chain() }),
      refusal: { code: "account.unlockFailed" },
    },
    {
      // Finding no account here would say nothing about the passkey.
      name: "a deployment with no account factory",
      world: async (key: Passkey) => {
        const full = chain(await accountOf(key))
        return { key, chain: { ...full, identity: { ...full.identity, catalog: [] } } }
      },
      refusal: { code: "wallet.notReady" },
    },
  ])("refuses $name", async ({ world, refusal }) => {
    const { key, chain: read } = await world(passkey())
    await expect(signIn(read, key.assert())).rejects.toMatchObject(refusal)
  })
})

describe("signIn with a backup passkey added on the web", () => {
  it.each([
    { name: "a synced backup", flags: VERIFIED_AND_BACKED_UP },
    // The web's backup rules admit it, though the first passkey's gate refuses one.
    { name: "a backup on one device", flags: VERIFIED_DEVICE_BOUND },
  ])(
    "opens the account of $name from the envelope its L1 key holds, under the account's whole key set",
    async ({ flags }) => {
      const root = passkey()
      const backup = passkey({ flags })
      const account = await backedUpAccountOf(root, backup)
      const found = await signIn(chain(account), backup.assert())
      expect({ ...found, msk: found.msk.toString() }).toEqual({
        msk: account.msk.toString(),
        address: account.l2Address,
        pubkeyHex: backup.pubkey,
        passkeys: [root.pubkey, backup.pubkey],
        tag: "ada",
        backup: true,
        name: expect.any(Function),
      })
    },
  )

  it("still opens the account with the sign-up passkey", async () => {
    const root = passkey()
    const account = await backedUpAccountOf(root, passkey())
    const found = await signIn(chain(account), root.assert())
    expect(found).toMatchObject({ address: account.l2Address, pubkeyHex: root.pubkey })
    expect(found.backup).toBeUndefined()
  })

  it("refuses a backup whose PRF does not open its envelope", async () => {
    const backup = passkey()
    const account = await backedUpAccountOf(passkey(), backup, randomBytes(32))
    await expect(signIn(chain(account), backup.assert())).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })

  it.each([
    {
      name: "whose PRF does not open its envelope",
      flags: VERIFIED_DEVICE_BOUND,
      sealedWith: randomBytes(32),
    },
    // User verification is checked before the envelope, so this answer opens nothing.
    { name: "that answered without user verification", flags: NOT_VERIFIED_DEVICE_BOUND },
  ])("refuses a backup on one device $name", async ({ flags, sealedWith }) => {
    const backup = passkey({ flags })
    const account = await backedUpAccountOf(passkey(), backup, sealedWith)
    await expect(signIn(chain(account), backup.assert())).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })
})

describe("phoneKeySignIn", () => {
  /** `root`'s account with a phone key beside it, sealed under the key's secret in the first slot. */
  const phoneKeyed = async (root = passkey(), secret = randomBytes(32)) => {
    const key = passkey()
    const account = await backedUpAccountOf(root, key, secret, "first")
    const phoneKey = { credentialId: key.credentialId, pubkey: key.pubkey, secret: hex(secret) }
    return { root, key, account, phoneKey }
  }

  it("opens the account its phone key's envelope holds, with the remembered passkey as its key, and says the phone key logged in", async () => {
    const { root, key, account, phoneKey } = await phoneKeyed()
    const ask = { tag: "ada", credentialId: root.credentialId, phoneKey }
    const found = await phoneKeySignIn(chain(account), ask)
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: root.pubkey,
      passkeys: [root.pubkey, key.pubkey],
      tag: "ada",
      byPhoneKey: true,
      name: expect.any(Function),
    })
  })

  it("opens the account as its backup passkey's when the phone remembers the account by its backup", async () => {
    const { root, key, account: base, phoneKey } = await phoneKeyed()
    const backup = passkey()
    const backedUp = await backedUpAccountOf(root, backup)
    const keys = [root.pubkey, backup.pubkey, key.pubkey]
    const metadata = { ...backedUp.metadata, ...base.metadata }
    const l2Address = await deriveAddress(base.msk, keys)
    const account = { ...base, keys, metadata, l2Address }
    const ask = { tag: "ada", credentialId: backup.credentialId, phoneKey }
    const found = await phoneKeySignIn(chain(account), ask)
    expect(found).toMatchObject({ address: l2Address, pubkeyHex: backup.pubkey, backup: true })
  })

  it.each([
    {
      name: "a tag that names no account",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => ({
        tag: "bob",
        credentialId: w.root.credentialId,
        phoneKey: w.phoneKey,
      }),
      code: "passkey.noWallet",
    },
    {
      name: "a phone key the account doesn't list",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => {
        const other = passkey()
        const phoneKey = { ...w.phoneKey, credentialId: other.credentialId, pubkey: other.pubkey }
        return { tag: "ada", credentialId: w.root.credentialId, phoneKey }
      },
      code: "account.unlockFailed",
    },
    {
      name: "a phone key under another key's name",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => ({
        tag: "ada",
        credentialId: w.root.credentialId,
        phoneKey: { ...w.phoneKey, pubkey: w.root.pubkey },
      }),
      code: "account.unlockFailed",
    },
    {
      name: "a key the account lists without an envelope",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => ({
        tag: "ada",
        credentialId: w.root.credentialId,
        phoneKey: { ...w.phoneKey, credentialId: w.root.credentialId, pubkey: w.root.pubkey },
      }),
      code: "account.unlockFailed",
    },
    {
      name: "a secret that doesn't open the envelope",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => ({
        tag: "ada",
        credentialId: w.root.credentialId,
        phoneKey: { ...w.phoneKey, secret: hex(randomBytes(32)) },
      }),
      code: "account.unlockFailed",
    },
    {
      name: "a remembered passkey the account doesn't list",
      ask: (w: Awaited<ReturnType<typeof phoneKeyed>>) => ({
        tag: "ada",
        credentialId: passkey().credentialId,
        phoneKey: w.phoneKey,
      }),
      code: "account.unlockFailed",
    },
  ])("refuses $name", async ({ ask, code }) => {
    const world = await phoneKeyed()
    await expect(phoneKeySignIn(chain(world.account), ask(world))).rejects.toMatchObject({ code })
  })
})

describe("signIn of a new account whose @tag still registers", () => {
  /** The tag a sign-up drew, which it named the passkey with. */
  const DRAWN = "brave-otter-42"
  const signedUp = () => passkey({ handle: handleNaming(DRAWN) })

  it("opens the account this phone holds, which no Registry record names yet, under the passkey's tag", async () => {
    const key = signedUp()
    const account = await accountOf(key)
    const found = await signIn(chain(undefined, [account.l2Address.toUpperCase()]), key.assert())
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      passkeys: [key.pubkey],
      tag: DRAWN,
      name: expect.any(Function),
    })
  })

  it("opens the account this phone holds with its phone key beside the passkey", async () => {
    const key = signedUp()
    const phoneKey = passkey().pubkey
    const keys = [key.pubkey, phoneKey]
    const l2Address = await chain().deriveAddress((await accountOf(key)).msk, keys)
    const found = await signIn(
      { ...chain(undefined, [l2Address]), phoneKeys: () => Promise.resolve([phoneKey]) },
      key.assert(),
    )
    expect(found).toMatchObject({ address: l2Address, pubkeyHex: key.pubkey, passkeys: keys })
  })

  it("opens it beside the one of this phone's phone keys it lists, read for its master key", async () => {
    const key = signedUp()
    const { msk } = await accountOf(key)
    const own = passkey().pubkey
    const keys = [key.pubkey, own]
    const l2Address = await chain().deriveAddress(msk, keys)
    const asked: string[] = []
    const found = await signIn(
      {
        ...chain(undefined, [l2Address]),
        phoneKeys: (msks) => (
          asked.push(...msks.map(String)), Promise.resolve([passkey().pubkey, own])
        ),
      },
      key.assert(),
    )
    expect(found).toMatchObject({ address: l2Address, pubkeyHex: key.pubkey, passkeys: keys })
    expect(asked).toContain(msk.toString())
  })

  it.each([
    { name: "a backup passkey", phoneKey: false },
    { name: "a phone key, which the phone also lists", phoneKey: true },
  ])("opens it beside $name, under the key set its sign-up saved", async ({ phoneKey }) => {
    const key = signedUp()
    const second = passkey().pubkey
    const keys = [key.pubkey, second]
    const l2Address = await chain().deriveAddress((await accountOf(key)).msk, keys)
    const found = await signIn(
      {
        ...chain(undefined, [l2Address]),
        phoneKeys: async () => (phoneKey ? [second] : []),
        keySets: [keys],
      },
      key.assert(),
    )
    expect(found).toMatchObject({ address: l2Address, pubkeyHex: key.pubkey, passkeys: keys })
  })

  it("opens a registered account through the Registry, whatever the phone holds", async () => {
    const key = passkey()
    const account = await accountOf(key)
    const found = await signIn(chain(account, [account.l2Address]), key.assert())
    expect(found).toMatchObject({ address: account.l2Address, tag: "ada" })
  })

  it.each([
    {
      name: "a phone that holds no account",
      world: async (key: Passkey) => ({ key, held: [] as string[] }),
    },
    {
      name: "a phone that holds another account",
      world: async (key: Passkey) => ({ key, held: [(await accountOf(signedUp())).l2Address] }),
    },
    {
      name: "another passkey than the held account's",
      world: async (key: Passkey) => ({
        key: signedUp(),
        held: [(await accountOf(key)).l2Address],
      }),
    },
    {
      name: "a held account whose passkey names no tag",
      world: async () => {
        const key = passkey({ handle: Buffer.concat([Buffer.from([0]), randomBytes(22)]) })
        return { key, held: [(await accountOf(key)).l2Address] }
      },
    },
  ])("refuses $name", async ({ world }) => {
    const { key, held } = await world(signedUp())
    await expect(signIn(chain(undefined, held), key.assert())).rejects.toMatchObject({
      code: "passkey.noWallet",
    })
  })
})

describe("signIn with an account still on the previous version", () => {
  // v6 cut over from this rollup. Its Registry, metadata registry and last account factory are v6's.
  const V5 = "4248422647"
  const V5_FACTORY = address("v5 factory")
  const leftBehind = (
    read: SignInChain,
    retired: Awaited<ReturnType<SignInChain["retiredRollups"]>> = [{ rollupVersion: V5 }],
  ): SignInChain => ({
    ...read,
    retiredRollups: async () => retired,
  })
  const onV5 = async (key: Passkey, factory = FACTORY) => ({
    ...(await accountOf(key, "ada", factory)),
    // Another Aztec generation derives another address from the same keys.
    l2Address: `0x${"5e".repeat(32)}`,
    rollupVersion: V5,
  })

  it.each([
    {
      name: "this deployment's account factory",
      factory: FACTORY,
      retired: [{ rollupVersion: V5 }],
    },
    {
      name: "that rollup's own account factory",
      factory: V5_FACTORY,
      retired: [{ rollupVersion: V5, accountFactory: V5_FACTORY }],
    },
  ])("sends a v5 account made on $name to the web wallet", async ({ factory, retired }) => {
    const key = passkey()
    const refused = signIn(leftBehind(chain(await onV5(key, factory)), retired), key.assert())
    await expect(refused).rejects.toMatchObject({
      name: "WalletError",
      code: "identity.unverified",
      data: { webWallet: WEB_WALLET, rollupVersion: V5 },
    })
  })

  it("reads no retired rollup when this rollup opens the account", async () => {
    const key = passkey()
    let reads = 0
    const read: SignInChain = {
      ...chain(await accountOf(key)),
      retiredRollups: async () => {
        reads += 1
        return [{ rollupVersion: V5 }]
      },
    }
    await expect(signIn(read, key.assert())).resolves.toMatchObject({ tag: "ada" })
    expect(reads).toBe(0)
  })

  it.each([
    {
      name: "the account's record names a rollup that is neither this one nor a retired one",
      read: async (key: Passkey) =>
        leftBehind(chain({ ...(await onV5(key)), rollupVersion: "99" })),
    },
    {
      name: "the retired rollups can't be read",
      read: async (key: Passkey) => ({
        ...chain(await onV5(key)),
        retiredRollups: () => Promise.reject(new Error("the old profile did not load")),
      }),
    },
    {
      name: "this deployment lists no retired rollup",
      read: async (key: Passkey) => chain(await onV5(key)),
    },
    {
      name: "the passkey's account is on no rollup",
      read: async () => leftBehind(chain(await onV5(passkey()))),
    },
  ])("keeps this rollup's refusal when $name", async ({ read }) => {
    const key = passkey()
    const refused = signIn(await read(key), key.assert())
    await expect(refused).rejects.toMatchObject({ code: "passkey.noWallet" })
  })
})

describe("listedPasskeys", () => {
  it("names the sign-up passkey and a backup by the ids a sign-in asks for", async () => {
    const root = passkey()
    const backup = passkey()
    const read = await chain(await backedUpAccountOf(root, backup)).byTag("ada")
    expect(listedPasskeys(read)).toEqual([
      { credentialId: root.credentialId },
      { credentialId: backup.credentialId, backup: true },
    ])
  })

  it("names the one passkey of an account without a backup", async () => {
    const root = passkey()
    const metadata = { [root.pubkey]: credentialIdToMetadata(root.credentialId) }
    const read = await chain({ ...(await accountOf(root)), metadata }).byTag("ada")
    expect(listedPasskeys(read)).toEqual([{ credentialId: root.credentialId }])
  })

  it("leaves out a phone key, which signs payments and never logs in", async () => {
    const root = passkey()
    const phoneKey = {
      ...passkey(),
      credentialId: Buffer.concat([Buffer.from("zkpk"), randomBytes(12)]).toString("base64url"),
    }
    const read = await chain(await backedUpAccountOf(root, phoneKey)).byTag("ada")
    expect(listedPasskeys(read)).toEqual([{ credentialId: root.credentialId }])
  })

  it("names none for a tag no account holds", async () => {
    expect(listedPasskeys(await chain().byTag("ada"))).toEqual([])
  })

  /** The account record a browser wrote for `keys`, each with the AAGUID its creation reported. */
  const recordOf = (keys: [Passkey, string?][]): AccountRecord => ({
    sequence: 1n,
    rollupVersion: 1n,
    factory: FACTORY,
    tag: "ada",
    fee: 0n,
    keys: keys.map(([key, aaguid]) => ({
      key: { qx: `0x${key.pubkey.slice(0, 64)}`, qy: `0x${key.pubkey.slice(64)}` },
      metadata: credentialIdToMetadata(key.credentialId),
      ...(aaguid && { facts: { aaguid, securityKey: false } }),
    })),
  })

  it("marks a passkey the account record says was made on a security key", async () => {
    const root = passkey()
    const key = passkey()
    const read = await chain(await backedUpAccountOf(root, key)).byTag("ada")
    const record = recordOf([[root], [key, ZERO_AAGUID]])
    record.keys[1]!.facts = { aaguid: ZERO_AAGUID, securityKey: true }
    expect(listedPasskeys(read, record)).toEqual([
      { credentialId: root.credentialId },
      { credentialId: key.credentialId, backup: true, securityKey: true },
    ])
  })

  it("names each passkey's manager where the account record names its AAGUID", async () => {
    const root = passkey()
    const backup = passkey()
    const read = await chain(await backedUpAccountOf(root, backup)).byTag("ada")
    const record = recordOf([[root], [backup, ONEPASSWORD_AAGUID]])
    expect(listedPasskeys(read, record)).toEqual([
      { credentialId: root.credentialId },
      {
        credentialId: backup.credentialId,
        backup: true,
        manager: providerNameFor(ONEPASSWORD_AAGUID),
      },
    ])
  })
})

describe("byOpening", () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const later = <T>(ms: number, value: T) =>
    new Promise<T>((done) => setTimeout(() => done(value), ms))

  it("takes a value that comes before the account opens, or within the grace after", async () => {
    vi.useFakeTimers()
    const early = byOpening(later(100, "record"), later(500, "opened"), 1_000)
    const inGrace = byOpening(later(1_200, "record"), later(500, "opened"), 1_000)
    await vi.advanceTimersByTimeAsync(1_500)
    expect([await early, await inGrace]).toEqual(["record", "record"])
  })

  it("gives up once the grace after the opening has passed, also when the opening failed", async () => {
    vi.useFakeTimers()
    const opened = later(500, "opened")
    const failed = later(500, undefined).then(() => Promise.reject(new Error("no account")))
    const answers = Promise.all([
      byOpening(later(5_000, "record"), opened, 1_000),
      byOpening(later(5_000, "record"), failed, 1_000),
    ])
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await answers).toEqual([undefined, undefined])
  })
})

describe("createdPasskey", () => {
  it("names the sign-up's passkey by the manager its creation reported", () => {
    const [icloud] = APPLE_ICLOUD_AAGUIDS
    expect(createdPasskey({ credentialId: "bmV3", aaguid: icloud })).toEqual({
      credentialId: "bmV3",
      manager: providerNameFor(icloud),
    })
  })

  it("names no manager for an AAGUID of zeros", () => {
    expect(createdPasskey({ credentialId: "bmV3", aaguid: ZERO_AAGUID })).toEqual({
      credentialId: "bmV3",
    })
  })
})
