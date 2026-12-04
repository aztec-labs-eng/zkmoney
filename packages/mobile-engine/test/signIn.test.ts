// Sign-in over a software passkey and an Ethereum that exists only in the tests.
import { randomBytes } from "node:crypto"
import type { OxideL1Reader } from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"
import { signIn } from "../src/app/signIn"
import {
  ENS_DOMAIN,
  NOT_VERIFIED,
  accountOf,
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
      refusal: { name: "NoWalletForPasskeyError" },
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
      refusal: { name: "NoWalletForPasskeyError" },
    },
    {
      name: "a passkey that returns no PRF",
      world: async () => ({ key: passkey({ prf: false }), chain: chain() }),
      refusal: { name: "NoPrfError" },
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
  it("opens the account from the envelope its L1 key holds, under the account's whole key set", async () => {
    const root = passkey()
    const backup = passkey()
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
  })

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
      name: "NoWalletForPasskeyError",
    })
  })
})
