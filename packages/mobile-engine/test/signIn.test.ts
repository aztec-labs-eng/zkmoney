// Sign-in over a software passkey and an Ethereum that exists only in the tests.
import { randomBytes } from "node:crypto"
import { credentialIdToMetadata, type OxideL1Reader } from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"
import { signIn, type SignInChain } from "../src/app/signIn"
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
  handleNaming,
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
