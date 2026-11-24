// Sign-in over a software passkey and an Ethereum that exists only in this file.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { deriveBootstrapKey, type OxideL1Reader } from "@obsidion/front-core/headless"
import { deriveMskFromPrfOutput, predictAccountAddressLocally } from "@obsidion/sdk"
import { getContractAddress, namehash, type Address, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { signIn, type SignInChain } from "../src/app/signIn"
import type { PasskeyAssertion } from "../src/protocol"

const sha256 = (...parts: Uint8Array[]) =>
  createHash("sha256").update(Buffer.concat(parts)).digest()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const address = (seed: string) => `0x${hex(sha256(Buffer.from(seed))).slice(0, 40)}` as Address

const REGISTRY = address("registry")
const FACTORY = address("factory")
const ROLLUP = "7"
const ENS_DOMAIN = "zk.test"
const VERIFIED_AND_BACKED_UP = 0x1d
const NOT_VERIFIED = 0x19

/** A P-256 key with a PRF, answering as iOS does: both slots and a challenge of its own. */
function passkey(opts: { flags?: number; prf?: boolean; handle?: Uint8Array } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const { x, y } = publicKey.export({ format: "jwk" })
  const prfFirst = randomBytes(32)
  const prfSecond = randomBytes(32)
  return {
    pubkey: hex(Buffer.from(x!, "base64url")) + hex(Buffer.from(y!, "base64url")),
    prfSecond,
    assert(): PasskeyAssertion {
      const authenticatorData = Buffer.concat([
        sha256(Buffer.from("staging.zk.money")),
        Buffer.from([opts.flags ?? VERIFIED_AND_BACKED_UP, 0, 0, 0, 0]),
      ])
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: "webauthn.get", challenge: randomBytes(32).toString("base64url") }),
      )
      const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)])
      return {
        credentialId: randomBytes(16).toString("base64url"),
        userHandle: hex(
          opts.handle ?? Buffer.concat([Buffer.from("ada"), Buffer.from([0]), randomBytes(22)]),
        ),
        authenticatorData: hex(authenticatorData),
        clientDataJSON: hex(clientDataJSON),
        signature: hex(sign("sha256", signed, privateKey)),
        ...(opts.prf !== false && { prfFirst: hex(prfFirst), prfSecond: hex(prfSecond) }),
        attachment: "platform",
      }
    },
  }
}
type Passkey = ReturnType<typeof passkey>

/** The address a master key and a key set derive: any function of both, whatever the set's order. */
const deriveAddress = async (msk: Fr, passkeys: readonly string[]) =>
  `0x${hex(sha256(msk.toBuffer(), Buffer.from([...passkeys].sort().join(","))))}`

interface Account {
  msk: Fr
  owner: Address
  keys: string[]
  l2Address: string
  /** The name it registered. The passkey in this file carries "ada". */
  name: string
}

/** The registered account of a passkey made on a phone, which binds the second PRF slot. */
async function accountOf(key: Passkey, name = "ada"): Promise<Account> {
  const msk = deriveMskFromPrfOutput(key.prfSecond)
  const owner = predictAccountAddressLocally(FACTORY, deriveBootstrapKey(msk).address)
  const l2Address = await deriveAddress(msk, [key.pubkey])
  return { msk, owner, keys: [key.pubkey], l2Address, name }
}

/** What the Registry answers once the anchor has read the account's record: the chain moved on. */
interface Later {
  l2Address?: string
  unnamed?: boolean
}

function chain(account?: Account, later: Later = {}): SignInChain {
  let recordReads = 0
  const at = (a: Address) =>
    account && a.toLowerCase() === account.owner.toLowerCase() ? account : undefined
  const entries = (a: Address) =>
    (at(a)?.keys ?? []).map((key) => ({
      key: { qx: `0x${key.slice(0, 64)}` as Hex, qy: `0x${key.slice(64)}` as Hex },
      metadata: "0xab" as Hex,
    }))
  const reader = {
    readNameOf: async (_registry: Address, a: Address) => {
      const held = at(a)
      return held && !(later.unnamed && recordReads > 0)
        ? namehash(`${held.name}.${ENS_DOMAIN}`)
        : `0x${"00".repeat(32)}`
    },
    getCode: async (a: Address) => (at(a) ? "0x60" : undefined),
    readAuthKeysCounted: async (a: Address, max: number) => ({
      entries: entries(a).slice(0, max),
      authKeyCount: entries(a).length,
    }),
    readAccountMetadataRegistry: async () => address("metadata registry"),
    readUserRecord: async (_registry: Address, a: Address) => {
      const held = at(a)
      if (!held) return null
      const l2Address = recordReads++ > 0 ? later.l2Address ?? held.l2Address : held.l2Address
      return { rollupVersion: BigInt(ROLLUP), l2Address }
    },
    readNamePortalRegistry: async () => REGISTRY,
    readFactoryImplementation: async (factory: Address) =>
      getContractAddress({ from: factory, nonce: 1n }),
  } as unknown as OxideL1Reader
  return {
    deriveAddress,
    identity: {
      reader,
      registry: REGISTRY,
      rollupVersion: ROLLUP,
      catalog: [
        {
          fpcAddress: address("fpc"),
          accountFactory: FACTORY,
          namePortal: address("name portal"),
          rollupVersion: ROLLUP,
        },
      ],
    },
    ensDomain: ENS_DOMAIN,
  }
}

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
      name: "an account whose record names another address once its anchor read it",
      world: async (key: Passkey) => {
        const account = await accountOf(key)
        return { key, chain: chain(account, { l2Address: `0x${"cd".repeat(32)}` }) }
      },
      refusal: { name: "UnverifiedOxideIdentityError" },
    },
    {
      name: "an account whose name is gone once its anchor read it",
      world: async (key: Passkey) => ({
        key,
        chain: chain(await accountOf(key), { unnamed: true }),
      }),
      refusal: { name: "NoWalletForPasskeyError" },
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
