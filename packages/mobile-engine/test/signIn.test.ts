// Sign-in over a software passkey and an Ethereum that exists only in this file.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  credentialIdHash,
  credentialIdToMetadata,
  deriveBootstrapKey,
  sealMasterKey,
  type OxideL1Reader,
  type RegistryTagResolution,
} from "@obsidion/front-core"
import type { PasskeyAssertResult, PasskeyCreation } from "@obsidion/passkey-web"
import { deriveMskFromPrfOutput, predictAccountAddressLocally } from "@obsidion/sdk"
import { bytesToHex, concat, getContractAddress, namehash, type Address, type Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  keptAnswers,
  nameAccount,
  RetiredAccountError,
  signIn,
  signUp,
  type SignInChain,
} from "../src/app/signIn"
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
/** A security key's flags: verified, and held on that key alone. */
const VERIFIED_ON_DEVICE = 0x05

/** A P-256 key with a PRF, answering as iOS does: both slots and a challenge of its own. */
function passkey(
  opts: { flags?: number; prf?: boolean; attachment?: "platform" | "cross-platform" } = {},
) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const { x, y } = publicKey.export({ format: "jwk" })
  const prfFirst = randomBytes(32)
  const prfSecond = randomBytes(32)
  const credentialId = randomBytes(16).toString("base64url")
  return {
    pubkey: hex(Buffer.from(x!, "base64url")) + hex(Buffer.from(y!, "base64url")),
    prfFirst,
    prfSecond,
    credentialId,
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
        credentialId,
        userHandle: hex(Buffer.concat([Buffer.from("ada"), Buffer.from([0]), randomBytes(22)])),
        authenticatorData: hex(authenticatorData),
        clientDataJSON: hex(clientDataJSON),
        signature: hex(sign("sha256", signed, privateKey)),
        ...(opts.prf !== false && { prfFirst: hex(prfFirst), prfSecond: hex(prfSecond) }),
        attachment: opts.attachment ?? "platform",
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
  /** Each key's metadata on L1, by key; any other key's names no credential the tests answer with. */
  metadata?: Record<string, Hex>
  /** How many keys L1 says the account holds, when more than it lists. */
  authKeyCount?: number
  l2Address: string
  /** The name it registered. The passkey in this file carries "ada". */
  name: string
  /** The rollup its record names, when not this one. */
  rollupVersion?: string
}

/** The registered account of a passkey made on a phone, which binds the second PRF slot. */
async function accountOf(key: Passkey, name = "ada"): Promise<Account> {
  const msk = deriveMskFromPrfOutput(key.prfSecond)
  const owner = predictAccountAddressLocally(FACTORY, deriveBootstrapKey(msk).address)
  const l2Address = await deriveAddress(msk, [key.pubkey])
  return { msk, owner, keys: [key.pubkey], l2Address, name }
}

function chain(account?: Account): SignInChain {
  const at = (a: Address) =>
    account && a.toLowerCase() === account.owner.toLowerCase() ? account : undefined
  const entries = (a: Address) =>
    (at(a)?.keys ?? []).map((key) => ({
      key: { qx: `0x${key.slice(0, 64)}` as Hex, qy: `0x${key.slice(64)}` as Hex },
      metadata: at(a)?.metadata?.[key] ?? ("0xab" as Hex),
    }))
  const reader = {
    readNameOf: async (_registry: Address, a: Address) => {
      const held = at(a)
      return held ? namehash(`${held.name}.${ENS_DOMAIN}`) : `0x${"00".repeat(32)}`
    },
    getCode: async (a: Address) => (at(a) ? "0x60" : undefined),
    readAuthKeysCounted: async (a: Address, max: number) => ({
      entries: entries(a).slice(0, max),
      authKeyCount: at(a)?.authKeyCount ?? entries(a).length,
    }),
    readAccountMetadataRegistry: async () => address("metadata registry"),
    readUserRecord: async (_registry: Address, a: Address) => {
      const held = at(a)
      return held
        ? { rollupVersion: BigInt(held.rollupVersion ?? ROLLUP), l2Address: held.l2Address }
        : null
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
    resolveTag: async (tag): Promise<RegistryTagResolution> =>
      account && tag === account.name
        ? {
            status: "resolved",
            account: account.owner,
            l2Address: account.l2Address,
            rollupId: ROLLUP,
            sipaStealthPublicKey: { x: 1n, y: 2n },
            xmtpAddress: account.owner,
          }
        : { status: "notFound" },
    ensDomain: ENS_DOMAIN,
    accountService: {
      accountServiceUrl: "https://account-service.test",
      accountServiceTestMode: false,
    },
  }
}

/** A backup's metadata as oxide's `add_passkey` writes it: its prefix, the envelope, then its id. */
const backupMetadata = (envelope: Uint8Array, credentialId: string): Hex =>
  concat([
    "0x01",
    credentialIdHash(credentialId),
    bytesToHex(envelope),
    credentialIdToMetadata(credentialId),
  ])

/**
 * `key`'s account once `spare` is added as its backup: the master key sealed under the backup's
 * first PRF output, for that account and that passkey unless `sealed` says otherwise.
 */
async function withBackup(
  key: Passkey,
  spare: Passkey,
  sealed: { prf?: Uint8Array; account?: Address; listedAs?: string } = {},
): Promise<Account> {
  const account = await accountOf(key)
  const envelope = await sealMasterKey({
    masterKey: account.msk.toBuffer(),
    prfOutput: sealed.prf ?? spare.prfFirst,
    slot: "first",
    account: sealed.account ?? account.owner,
    credentialId: spare.credentialId,
  })
  const keys = [key.pubkey, spare.pubkey]
  return {
    ...account,
    keys,
    metadata: { [sealed.listedAs ?? spare.pubkey]: backupMetadata(envelope, spare.credentialId) },
    l2Address: await deriveAddress(account.msk, keys),
  }
}

/** Account-service's claim ledger, answering with the tags each master key's bootstrap key reserved. */
function ledger(claims: { msk: Fr; tag: string }[] = []) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!url.endsWith("/domain/reservation")) return new Response(null, { status: 404 })
    const { keyId } = JSON.parse(String(init.body)) as { keyId: string }
    const nameHashes = claims
      .filter(({ msk }) => deriveBootstrapKey(msk).address.toLowerCase() === keyId.toLowerCase())
      .map(({ tag }) => namehash(`${tag}.${ENS_DOMAIN}`))
    return new Response(JSON.stringify({ nameHashes }), { status: 200 })
  })
}

beforeEach(() => ledger())
afterEach(() => vi.unstubAllGlobals())

describe("signIn", () => {
  it("finds the account the passkey's key is installed on, with its name", async () => {
    const key = passkey()
    const account = await accountOf(key)
    const answer = key.assert()
    const found = await signIn(chain(account), answer)
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      credentialId: answer.credentialId,
      passkeys: [key.pubkey],
      role: "sign-up",
      backupEligible: true,
      tag: "ada",
    })
  })

  it("says when the passkey is one no other device holds", async () => {
    const key = passkey({ flags: VERIFIED_ON_DEVICE, attachment: "cross-platform" })
    const found = await signIn(chain(await accountOf(key)), key.assert())
    expect(found).toMatchObject({ role: "sign-up", backupEligible: false })
  })

  it("leaves an account that registered another name than the passkey's for the person to name", async () => {
    const key = passkey()
    const account = await accountOf(key, "bob")
    const found = await signIn(chain(account), key.assert())
    expect(found).toMatchObject({
      address: account.l2Address,
      unnamed: {
        registered: {
          nameHash: namehash(`bob.${ENS_DOMAIN}`),
          address: account.l2Address,
          ensDomain: ENS_DOMAIN,
        },
      },
    })
    expect(found.tag).toBeUndefined()
    // The typed tag names it in the form that hashes to the record's name, however it was typed.
    const { unnamed, ...rest } = nameAccount(found, "@Bob")
    expect(unnamed).toBeUndefined()
    expect(rest).toEqual({ ...found, unnamed: undefined, tag: "bob" })
    expect(() => nameAccount(found, "ada")).toThrow(
      expect.objectContaining({ code: "onboarding.tagMismatch" }),
    )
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
      // Its key is on no account, so the passkey is asked once more before the ledger is.
      name: "another passkey than the account's at first",
      world: async (key: Passkey) => ({ key: passkey(), chain: chain(await accountOf(key)) }),
      refusal: { code: "account.unlockWithPasskey" },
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

/** A rollup the deployment retired, whose Aztec generation derives another address. */
const RETIRED = "5"

/**
 * `read` with the retired rollup's generation under the same factory, as `withRetiredGenerations`
 * builds it; `incomplete` when the retired rollups failed to load.
 */
function withRetired(read: SignInChain, incomplete = false): SignInChain {
  const [current] = read.identity.catalog
  return {
    ...read,
    identity: incomplete
      ? { ...read.identity, catalogIncomplete: true }
      : {
          ...read.identity,
          admissibleRollupVersions: new Set([ROLLUP, RETIRED]),
          catalog: [
            ...read.identity.catalog,
            { ...current!, fpcAddress: address("retired fpc"), rollupVersion: RETIRED },
          ],
        },
  }
}

/** The account of `key` made on the retired rollup and never upgraded: its record holds that address. */
const onRetired = async (key: Passkey): Promise<Account> => ({
  ...(await accountOf(key)),
  rollupVersion: RETIRED,
  l2Address: `0x${"5e".repeat(32)}`,
})

describe("signIn with an account on a retired rollup", () => {
  it("sends an account the Registry names only there to the web wallet", async () => {
    const key = passkey()
    await expect(signIn(withRetired(chain(await onRetired(key))), key.assert())).rejects.toThrow(
      RetiredAccountError,
    )
  })

  it("sends it there though the claim ledger holds the tag it reserved", async () => {
    const key = passkey()
    const account = await onRetired(key)
    ledger([{ msk: account.msk, tag: "ada" }])
    await expect(signIn(withRetired(chain(account)), key.assert())).rejects.toThrow(
      RetiredAccountError,
    )
  })

  it("sends an account whose record stayed on the retired rollup at this generation's address there too", async () => {
    // A roll between rollups of one Aztec version keeps the address, and only the web wallet moves the record.
    const key = passkey()
    const account = { ...(await accountOf(key)), rollupVersion: RETIRED }
    await expect(signIn(withRetired(chain(account)), key.assert())).rejects.toThrow(
      RetiredAccountError,
    )
  })

  it("signs in an account whose record is current, as before", async () => {
    const key = passkey()
    const account = await accountOf(key)
    expect(await signIn(withRetired(chain(account)), key.assert())).toMatchObject({
      address: account.l2Address,
      tag: "ada",
    })
  })

  it.each([
    {
      name: "a passkey of no account",
      world: async () => withRetired(chain()),
      refusal: { name: "NoWalletForPasskeyError" },
    },
    {
      name: "an account whose record names another address on this rollup",
      world: async (key: Passkey) =>
        withRetired(chain({ ...(await accountOf(key)), l2Address: `0x${"cd".repeat(32)}` })),
      refusal: { name: "NoWalletForPasskeyError" },
    },
    {
      // Finding no account says nothing when the retired rollups' generations are missing.
      name: "a passkey of no account while the retired rollups failed to load",
      world: async () => withRetired(chain(), true),
      refusal: { code: "wallet.notReady" },
    },
    {
      name: "an account on the retired rollup while the retired rollups failed to load",
      world: async (key: Passkey) => withRetired(chain(await onRetired(key)), true),
      refusal: { code: "wallet.notReady" },
    },
  ])("refuses $name", async ({ world, refusal }) => {
    const key = passkey()
    // The earlier answer settles a key no account lists.
    await expect(signIn(await world(key), key.assert(), key.assert())).rejects.toMatchObject(
      refusal,
    )
  })
})

describe("signIn with a backup passkey", () => {
  it("opens the account its handle names as the backup, with the account's whole key set", async () => {
    const key = passkey()
    const spare = passkey()
    const account = await withBackup(key, spare)
    const found = await signIn(chain(account), spare.assert())
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: spare.pubkey,
      credentialId: spare.credentialId,
      passkeys: [key.pubkey, spare.pubkey],
      role: "backup",
      backupEligible: true,
      tag: "ada",
    })
  })

  it("opens the account its sign-up passkey made as before, without reading the tag", async () => {
    const key = passkey()
    const spare = passkey()
    const account = await withBackup(key, spare)
    const unread = {
      ...chain(account),
      resolveTag: () => Promise.reject(new Error("the sign-up passkey read the tag")),
    }
    expect(await signIn(unread, key.assert())).toMatchObject({
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      passkeys: [key.pubkey, spare.pubkey],
      role: "sign-up",
      tag: "ada",
    })
  })

  it.each([
    {
      name: "an envelope sealed for another account",
      sealed: () => ({ account: address("another account") }),
    },
    { name: "an envelope another passkey's PRF sealed", sealed: () => ({ prf: randomBytes(32) }) },
    {
      // The credential names the entry, but its signature carries another key than the entry's.
      name: "a backup listed under another key than its own",
      sealed: (key: Passkey) => ({ listedAs: key.pubkey }),
    },
  ])("refuses $name", async ({ sealed }) => {
    const key = passkey()
    const spare = passkey()
    const read = chain(await withBackup(key, spare, sealed(key)))
    await expect(signIn(read, spare.assert())).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })

  it("refuses an account that lists more keys than were read", async () => {
    const key = passkey()
    const spare = passkey()
    const read = chain({ ...(await withBackup(key, spare)), authKeyCount: 9 })
    await expect(signIn(read, spare.assert())).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })

  it("finds no wallet when its handle names no account", async () => {
    const key = passkey()
    const spare = passkey()
    // The account registered "bob", and the backup's handle carries "ada".
    const read = chain({ ...(await withBackup(key, spare)), name: "bob" })
    const first = spare.assert()
    await expect(signIn(read, first)).rejects.toMatchObject({ code: "account.unlockWithPasskey" })
    await expect(signIn(read, spare.assert(), first)).rejects.toMatchObject({
      name: "NoWalletForPasskeyError",
    })
  })

  it("refuses a backup's answer without user verification", async () => {
    const key = passkey()
    const spare = passkey({ flags: NOT_VERIFIED })
    const read = chain(await withBackup(key, spare))
    await expect(signIn(read, spare.assert())).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })
})

describe("signIn through the claim ledger", () => {
  it("finds a sign-up that never paid on the passkey's second answer, under its reserved tag", async () => {
    const key = passkey()
    const account = await accountOf(key)
    ledger([{ msk: account.msk, tag: "ada" }])
    const first = key.assert()
    await expect(signIn(chain(), first)).rejects.toMatchObject({
      code: "account.unlockWithPasskey",
    })
    const found = await signIn(chain(), key.assert(), first)
    expect({ ...found, msk: found.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      credentialId: key.credentialId,
      passkeys: [key.pubkey],
      role: "sign-up",
      backupEligible: true,
      reserved: "ada",
    })
  })

  it.each([
    {
      name: "a passkey neither Ethereum nor the ledger names",
      claims: () => [],
      earlier: (key: Passkey) => key.assert(),
      refusal: { name: "NoWalletForPasskeyError" },
    },
    {
      name: "an earlier answer from another passkey",
      claims: (account: { msk: Fr }) => [{ msk: account.msk, tag: "ada" }],
      earlier: () => passkey().assert(),
      refusal: { code: "account.unlockFailed" },
    },
  ])("refuses $name", async ({ claims, earlier, refusal }) => {
    const key = passkey()
    ledger(claims(await accountOf(key)))
    await expect(signIn(chain(), key.assert(), earlier(key))).rejects.toMatchObject(refusal)
  })

  it("leaves a reservation under another tag than the passkey's for the person to name", async () => {
    const key = passkey()
    const account = await accountOf(key)
    ledger([
      { msk: account.msk, tag: "bob" },
      { msk: account.msk, tag: "cris" },
    ])
    const found = await signIn(chain(), key.assert(), key.assert())
    expect(found).toMatchObject({
      address: account.l2Address,
      unnamed: {
        reserved: {
          nameHashes: [namehash(`bob.${ENS_DOMAIN}`), namehash(`cris.${ENS_DOMAIN}`)],
          ensDomain: ENS_DOMAIN,
        },
      },
    })
    expect(found.reserved).toBeUndefined()
    const named = nameAccount(found, "CRIS")
    expect(named).toMatchObject({ address: account.l2Address, reserved: "cris" })
    expect(named.unnamed).toBeUndefined()
    expect(() => nameAccount(found, "ada")).toThrow(
      expect.objectContaining({ code: "onboarding.tagMismatch" }),
    )
  })

  it("names no account whose passkey carries its tag", async () => {
    const key = passkey()
    const found = await signIn(chain(await accountOf(key)), key.assert())
    expect(() => nameAccount(found, "ada")).toThrow(expect.objectContaining({ code: "invariant" }))
  })

  it("settles a passkey's key with its next answer alone", async () => {
    const key = passkey()
    const other = passkey()
    ledger([{ msk: (await accountOf(key)).msk, tag: "ada" }])
    const answers = keptAnswers()
    const signIns = (on: SignInChain, answer: PasskeyAssertion) =>
      answers(answer, (earlier) => signIn(on, answer, earlier))
    const unsettled = { code: "account.unlockWithPasskey" }
    await expect(signIns(chain(), key.assert())).rejects.toMatchObject(unsettled)
    // Another passkey's answer settles nothing, and takes the first one's place.
    await expect(signIns(chain(), other.assert())).rejects.toMatchObject(unsettled)
    await expect(signIns(chain(), key.assert())).rejects.toMatchObject(unsettled)
    expect(await signIns(chain(), key.assert())).toMatchObject({ reserved: "ada" })
  })
})

describe("signUp", () => {
  /** What creating `key` on this phone gives the page: its PRF in the second slot. */
  const creation = (
    key: Passkey,
    verified = true,
    read?: boolean,
    backupEligible = true,
  ): PasskeyCreation => ({
    created: {
      credentialId: "q83v",
      pubkey: Buffer.from(key.pubkey, "hex"),
      userVerified: verified,
      userHandle: Buffer.from("ada"),
      transports: ["internal"],
    },
    ...(read !== undefined && { chained: { userVerified: read } as PasskeyAssertResult }),
    slot: "second",
    prfOutput: key.prfSecond,
    securityKey: !backupEligible,
    backupEligible,
  })

  it("opens the account a sign-in with the passkey finds once the tag is claimed", async () => {
    const key = passkey()
    const opened = await signUp(deriveAddress, creation(key))
    const account = await accountOf(key)
    expect({ ...opened, msk: opened.msk.toString() }).toEqual({
      msk: account.msk.toString(),
      address: account.l2Address,
      pubkeyHex: key.pubkey,
      credentialId: "q83v",
      passkeys: [key.pubkey],
      role: "sign-up",
      backupEligible: true,
    })
    expect(await signIn(chain(account), key.assert())).toMatchObject({ address: opened.address })
  })

  it.each([
    { name: "a creation", verified: false, read: undefined },
    { name: "the read that stood in for a creation", verified: true, read: false },
  ])("refuses a PRF that $name gave without user verification", async ({ verified, read }) => {
    await expect(signUp(deriveAddress, creation(passkey(), verified, read))).rejects.toMatchObject({
      code: "account.unlockFailed",
    })
  })

  it("says when the new passkey is one no other device holds", async () => {
    const opened = await signUp(deriveAddress, creation(passkey(), true, undefined, false))
    expect(opened).toMatchObject({ role: "sign-up", backupEligible: false })
  })

  it("takes the verification of the read that stood in for the creation", async () => {
    const key = passkey()
    const opened = await signUp(deriveAddress, creation(key, false, true))
    expect(opened.passkeys).toEqual([key.pubkey])
  })
})
