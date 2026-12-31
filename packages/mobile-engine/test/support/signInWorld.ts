// A software passkey and an Ethereum that exists only in the tests, for the app's own sign-in.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { PrfSlot } from "@obsidion/core/types"
import {
  credentialIdToMetadata,
  deriveBootstrapKey,
  parseKeyMetadata,
  sealMasterKey,
  type OxideL1Reader,
} from "@obsidion/front-core/headless"
import { backupKeyEntry, deriveMskFromPrfOutput, predictAccountAddressLocally } from "@obsidion/sdk"
import { bytesToHex, getContractAddress, namehash, type Address, type Hex } from "viem"
import type { SignInChain } from "../../src/app/signIn"
import type { PasskeyAssertion } from "../../src/protocol"

export const sha256 = (...parts: Uint8Array[]) =>
  createHash("sha256").update(Buffer.concat(parts)).digest()
export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
export const address = (seed: string) =>
  `0x${hex(sha256(Buffer.from(seed))).slice(0, 40)}` as Address

export const REGISTRY = address("registry")
export const FACTORY = address("factory")
export const ROLLUP = "7"
export const ENS_DOMAIN = "zk.test"
export const WEB_WALLET = "https://wallet.zk.test"
export const VERIFIED_AND_BACKED_UP = 0x1d
export const NOT_VERIFIED = 0x19
export const VERIFIED_DEVICE_BOUND = 0x05
export const NOT_VERIFIED_DEVICE_BOUND = 0x01

/** The handle the app's sign-up gives a passkey: the tag it drew, then 22 bytes of its own. */
export const handleNaming = (tag: string) =>
  Buffer.concat([Buffer.from(tag), Buffer.from([0]), randomBytes(22)])

/** A P-256 key with a PRF, answering as iOS does: both slots and a challenge of its own. */
export function passkey(opts: { flags?: number; prf?: boolean; handle?: Uint8Array } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const { x, y } = publicKey.export({ format: "jwk" })
  const prfFirst = randomBytes(32)
  const prfSecond = randomBytes(32)
  const credentialId = randomBytes(16).toString("base64url")
  return {
    pubkey: hex(Buffer.from(x!, "base64url")) + hex(Buffer.from(y!, "base64url")),
    prfSecond,
    credentialId,
    assert(): PasskeyAssertion {
      const authenticatorData = Buffer.concat([
        sha256(Buffer.from("dev.zk.money")),
        Buffer.from([opts.flags ?? VERIFIED_AND_BACKED_UP, 0, 0, 0, 0]),
      ])
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: "webauthn.get", challenge: randomBytes(32).toString("base64url") }),
      )
      const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)])
      return {
        credentialId,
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
export type Passkey = ReturnType<typeof passkey>

/** The address a master key and a key set derive: any function of both, whatever the set's order. */
export const deriveAddress = async (msk: Fr, passkeys: readonly string[]) =>
  `0x${hex(sha256(msk.toBuffer(), Buffer.from([...passkeys].sort().join(","))))}`

export interface Account {
  msk: Fr
  owner: Address
  keys: string[]
  l2Address: string
  /** The name it registered. The passkey in this file carries "ada". */
  name: string
  /** Each key's L1 metadata, by key; a key without one gets filler. */
  metadata?: Record<string, Hex>
  /** The rollup its record names; this rollup's when absent. */
  rollupVersion?: string
}

/** The registered account of a passkey made on a phone, which binds the second PRF slot. */
export async function accountOf(key: Passkey, name = "ada", factory = FACTORY): Promise<Account> {
  const msk = deriveMskFromPrfOutput(key.prfSecond)
  const owner = predictAccountAddressLocally(factory, deriveBootstrapKey(msk).address)
  const l2Address = await deriveAddress(msk, [key.pubkey])
  return { msk, owner, keys: [key.pubkey], l2Address, name }
}

/**
 * `root`'s account after `backup` was added on the web: the backup's key is installed with an
 * envelope that holds the master key, sealed under `sealedWith` in `slot` (by default the backup's
 * second PRF output). A phone key's is sealed under its secret in the first slot.
 */
export async function backedUpAccountOf(
  root: Passkey,
  backup: Passkey,
  sealedWith: Uint8Array = backup.prfSecond,
  slot: PrfSlot = "second",
): Promise<Account> {
  const one = await accountOf(root)
  const envelope = await sealMasterKey({
    masterKey: one.msk.toBuffer(),
    prfOutput: sealedWith,
    slot,
    account: one.owner,
    credentialId: backup.credentialId,
  })
  const keys = [root.pubkey, backup.pubkey]
  return {
    ...one,
    keys,
    l2Address: await deriveAddress(one.msk, keys),
    metadata: {
      [root.pubkey]: credentialIdToMetadata(root.credentialId),
      [backup.pubkey]: backupKeyEntry({
        pubkey: { qx: `0x${backup.pubkey.slice(0, 64)}`, qy: `0x${backup.pubkey.slice(64)}` },
        credentialId: credentialIdToMetadata(backup.credentialId),
        envelope: bytesToHex(envelope),
      }).metadata,
    },
  }
}

/** An Ethereum that names `account`, on a phone whose page holds the accounts in `held`. */
export function chain(account?: Account, held: readonly string[] = []): SignInChain {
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
      authKeyCount: entries(a).length,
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
    ensDomain: ENS_DOMAIN,
    held,
    retiredRollups: async () => [],
    webWallet: WEB_WALLET,
    byTag: async (tag) => {
      if (!account || tag !== account.name) return { kind: "notFound" }
      const keys = entries(account.owner).map(({ key, metadata }) => ({
        pubkeyHex: `${key.qx.slice(2)}${key.qy.slice(2)}`,
        metadata,
        parsed: parseKeyMetadata(metadata),
      }))
      return {
        kind: "resolved",
        tag,
        account: account.owner,
        l2Address: account.l2Address,
        keys,
        moreKeys: keys.length > 1,
      }
    },
  }
}
