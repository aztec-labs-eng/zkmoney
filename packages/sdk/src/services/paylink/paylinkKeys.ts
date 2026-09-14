import { ContractArtifact } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { DomainSeparator } from "@aztec/constants"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeSharedTaggingSecret } from "@aztec/stdlib/logs"
import {
  CompleteAddress,
  ContractInstanceWithAddress,
  computePartialAddress,
} from "@aztec/stdlib/contract"
import { KeyValidationRequest } from "@aztec/stdlib/kernel"
import {
  PublicKeys,
  computeAppSecretKey,
  deriveKeys,
  deriveMasterIncomingViewingSecretKey,
  deriveMasterNullifierHidingSecretKey,
  deriveMasterOutgoingViewingSecretKey,
  derivePublicKeyFromSecretKey,
  hashPublicKey,
  type KeyPrefix,
  type PublicKey,
} from "@aztec/stdlib/keys"
import { DEFAULT_CONTRACTS, registerContractInPXE, type ContractName } from "@obsidion/contracts"
import { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

export interface PaylinkKeyMaterial {
  publicKeys: PublicKeys
  secretKey: Fr
  taggingSecret?: Fr
  // v5 `PublicKeys` keeps only `tpkMHash`, so the tagging PUBLIC key point — the
  // one key a caller can supply ("pass in our own tagging key") — rides here.
  taggingPublicKey?: PublicKey
  /** The `(day, n)` slot under the master secret; absent for keys not derived from one. */
  nonce?: { day: number; n: number }
}

export interface PaylinkDerivedKeyMaterial extends PaylinkKeyMaterial {
  taggingSecret: Fr
  taggingPublicKey: PublicKey
}

type PaylinkKeySet = {
  completeAddress: CompleteAddress
  publicKeys: PublicKeys
  masterNullifierHidingKey: GrumpkinScalar
  masterIncomingViewingSecretKey: GrumpkinScalar
  masterOutgoingViewingSecretKey: GrumpkinScalar
  masterTaggingSecretKey?: GrumpkinScalar
  // v5 PublicKeys stores only hashes for n/ov/t (raw point only for ivpk), so
  // the raw master points the keystore serves are derived here and cached.
  // Tagging point is absent when only the secret-less claim material is known.
  masterPublicKeys: Partial<Record<KeyPrefix, PublicKey>>
}

const PAYLINK_KEY_ACCOUNTS = Symbol.for("obsidion.paylinkKeyAccounts")
const PAYLINK_KEY_ORIGINALS = Symbol.for("obsidion.paylinkKeyOriginals")

type KeyStoreMethods = {
  getAccounts: () => Promise<AztecAddress[]>
  hasAccount: (account: AztecAddress) => Promise<boolean>
  getMasterIncomingViewingSecretKey: (account: AztecAddress) => Promise<GrumpkinScalar>
  getAppOutgoingViewingSecretKey: (account: AztecAddress, app: AztecAddress) => Promise<Fr>
  getMasterNullifierPublicKey: (account: AztecAddress) => Promise<PublicKey>
  getMasterIncomingViewingPublicKey: (account: AztecAddress) => Promise<PublicKey>
  getMasterOutgoingViewingPublicKey: (account: AztecAddress) => Promise<PublicKey>
  getMasterTaggingPublicKey: (account: AztecAddress) => Promise<PublicKey>
  getMasterSecretKey: (pkMHash: Fr) => Promise<GrumpkinScalar>
  getKeyValidationRequest: (
    pkMHash: Fr,
    contractAddress: AztecAddress,
  ) => Promise<KeyValidationRequest>
  accountHasKey: (account: AztecAddress, pkMHash: Fr) => Promise<boolean>
}

type PatchedKeyStore = KeyStoreMethods & {
  [PAYLINK_KEY_ACCOUNTS]?: Map<string, PaylinkKeySet>
  [PAYLINK_KEY_ORIGINALS]?: KeyStoreMethods
}

const KEY_PREFIXES: KeyPrefix[] = ["n", "iv", "ov", "t"]

// Frozen 4-byte ASCII selectors ("PLNK" / "PLTG"). Changing either orphans the refund path for
// every paylink already created under it.
const PAYLINK_SECRET_SEPARATOR = 0x504c4e4b
const PAYLINK_TAGGING_SEPARATOR = 0x504c5447

// Frozen per-flavor domain ids mixed into the hash. 0 is unused so a missing field cannot collide.
function paylinkFlavorId(flavor: ContractName): Fr {
  switch (flavor) {
    case DEFAULT_CONTRACTS.paylinkDirect:
      return new Fr(1)
    case DEFAULT_CONTRACTS.paylinkEmail:
      return new Fr(2)
    default:
      throw new Error(`unsupported paylink flavor: ${flavor}`)
  }
}

// Per-day nonce ceiling shared by creation (first free slot) and recovery (scan width). Raising it
// widens the recovery scan for all history, so bump deliberately.
export const MAX_PAYLINK_NONCES_PER_DAY = 64

/**
 * Paylink key material bound to the creator's master secret and a `(day, n, flavor)` nonce — `day`
 * is days since the unix epoch at creation, `n` the first free slot that day for this flavor.
 *
 * A link holder knows `secret` but not the master secret, so the tagging secret stays creator-only.
 */
export async function deriveDeterministicPaylinkKeys(
  masterSecret: Fr,
  day: number,
  n: number,
  flavor: ContractName,
): Promise<PaylinkDerivedKeyMaterial> {
  // Catches a seconds/ms timestamp or a DDMMYYYY-style date passed as `day`; 100_000 is year ~2243.
  if (!Number.isInteger(day) || day < 0 || day > 100_000) {
    throw new Error(`paylink day must be an epoch-day index (see epochDay()), got ${day}`)
  }
  const nonceFields = [masterSecret, new Fr(day), new Fr(n), paylinkFlavorId(flavor)]
  const [secretKey, taggingSecret] = await Promise.all([
    poseidon2HashWithSeparator(nonceFields, PAYLINK_SECRET_SEPARATOR),
    poseidon2HashWithSeparator(nonceFields, PAYLINK_TAGGING_SEPARATOR),
  ])
  return { ...(await derivePaylinkKeys({ secretKey, taggingSecret })), nonce: { day, n } }
}

/**
 * The creator's key material for an escrow a funding transfer announced by `(day, secret)`: the
 * slot on that day whose derived secret matches. Undefined when none does, so a lane from another
 * account's master secret, or from bring-your-own keys, recovers nothing.
 */
export async function findPaylinkKeysForDay(
  masterSecret: Fr,
  day: number,
  secret: Fr,
  flavor: ContractName,
): Promise<PaylinkDerivedKeyMaterial | undefined> {
  for (let n = 0; n < MAX_PAYLINK_NONCES_PER_DAY; n++) {
    const candidate = await poseidon2HashWithSeparator(
      [masterSecret, new Fr(day), new Fr(n), paylinkFlavorId(flavor)],
      PAYLINK_SECRET_SEPARATOR,
    )
    if (candidate.equals(secret))
      return deriveDeterministicPaylinkKeys(masterSecret, day, n, flavor)
  }
  return undefined
}

export async function derivePaylinkKeys(input: {
  secretKey: Fr
  taggingSecret: Fr
}): Promise<PaylinkDerivedKeyMaterial> {
  const { secretKey, taggingSecret } = input

  const masterTaggingSecretKey = derivePaylinkTaggingSecretKey(taggingSecret)
  const taggingPublicKey = await derivePublicKeyFromSecretKey(masterTaggingSecretKey)
  const publicKeys = await reconstructPaylinkPublicKeys(secretKey, taggingPublicKey)

  return {
    publicKeys,
    secretKey,
    taggingSecret,
    taggingPublicKey,
  }
}

/**
 * Rebuild the full paylink `PublicKeys` from `secret` plus the one key that
 * can't be derived from it. Every master key except tagging (nullifier,
 * incoming/outgoing viewing, message-signing, fallback) is a pure function of
 * `secret`, so `deriveKeys` produces them; only the tagging key comes from a
 * separate tagging secret, so it is the sole key a share link has to carry and
 * the only slot overridden here (v5 `PublicKeys` stores `tpkMHash`, hence the
 * `hashPublicKey`).
 */
export async function reconstructPaylinkPublicKeys(
  secretKey: Fr,
  taggingPublicKey: PublicKey,
): Promise<PublicKeys> {
  return paylinkPublicKeysFromTaggingHash(secretKey, await hashPublicKey(taggingPublicKey))
}

/** `reconstructPaylinkPublicKeys` from the tagging key's hash, as a funding transfer's lane carries it. */
export async function paylinkPublicKeysFromTaggingHash(
  secretKey: Fr,
  tpkMHash: Fr,
): Promise<PublicKeys> {
  const { publicKeys } = await deriveKeys(secretKey)
  return new PublicKeys(
    publicKeys.npkMHash,
    publicKeys.ivpkM,
    publicKeys.ovpkMHash,
    tpkMHash,
    publicKeys.mspkMHash,
    publicKeys.fbpkMHash,
  )
}

export function derivePaylinkTaggingSecretKey(taggingSecret: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([taggingSecret, DomainSeparator.TSK_M])
}

/**
 * The tagging PUBLIC key point behind a paylink's tagging secret. v5 stores only
 * its hash (`tpkMHash`) on `PublicKeys`, so callers that need the point (e.g. the
 * share link's `taggingPublicKey`) derive it on demand from the tagging secret.
 */
export async function derivePaylinkTaggingPublicKey(taggingSecret: Fr): Promise<PublicKey> {
  return derivePublicKeyFromSecretKey(derivePaylinkTaggingSecretKey(taggingSecret))
}

export async function buildPaylinkCompleteAddress(
  instance: ContractInstanceWithAddress,
  publicKeys: PublicKeys,
): Promise<CompleteAddress> {
  return CompleteAddress.create(instance.address, publicKeys, await computePartialAddress(instance))
}

/**
 * The ECDH point behind the `(creator -> escrow)` tag on the escrow's token note.
 *
 * A create that leaves the tx-level tag sender at the creator makes that note discoverable only
 * where the creator is a local account. This point is what a link holder registers instead (see
 * {@link registerEscrowTagSecret}) -- `AppTaggingSecret` silos and directs a registered point
 * exactly as it does a sender-derived one, so the tags coincide. The creator computes it from the
 * escrow's side, which is the side a link rebuilds; ECDH is symmetric, so both agree.
 *
 * Scoped to one ephemeral escrow, and the link it rides already authorizes spending that escrow.
 */
export async function computeEscrowTagSecret(args: {
  instance: ContractInstanceWithAddress
  keyMaterial: PaylinkKeyMaterial
  creator: AztecAddress
}): Promise<PublicKey> {
  const completeAddress = await buildPaylinkCompleteAddress(
    args.instance,
    args.keyMaterial.publicKeys,
  )
  const point = await computeSharedTaggingSecret(
    completeAddress,
    deriveMasterIncomingViewingSecretKey(args.keyMaterial.secretKey),
    args.creator,
  )
  if (!point) {
    throw new Error(`escrow tag secret: ${args.creator.toString()} is not a valid address`)
  }
  return point
}

/**
 * Register a link-borne escrow tag secret so this PXE discovers the escrow's token note. Adding a
 * source clears the contract-sync cache, so every contract re-syncs against it -- a claim pays one
 * extra sweep, which is why this is called on claim paths only.
 */
export async function registerEscrowTagSecret(args: {
  wallet: ObsidionWallet
  escrow: AztecAddress
  secret: PublicKey
}): Promise<void> {
  const pxe = args.wallet.pxe as unknown as {
    registerTaggingSecretSource?: (source: {
      kind: "arbitrary-secret"
      recipient: AztecAddress
      secret: PublicKey
    }) => Promise<void>
  }
  if (typeof pxe.registerTaggingSecretSource !== "function") {
    throw new Error("PXE.registerTaggingSecretSource() is missing — requires @aztec/pxe >= v5")
  }
  await pxe.registerTaggingSecretSource({
    kind: "arbitrary-secret",
    recipient: args.escrow,
    secret: args.secret,
  })
}

export async function registerPaylinkContractWithKeys(args: {
  wallet: ObsidionWallet
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  keyMaterial: PaylinkKeyMaterial
}): Promise<CompleteAddress> {
  const { wallet, instance, artifact, keyMaterial } = args
  const completeAddress = await buildPaylinkCompleteAddress(instance, keyMaterial.publicKeys)
  const keySet = await buildPaylinkKeySet(completeAddress, keyMaterial)

  // Guarded: only the escrow instance is new here; the paylink CLASS is
  // already in the PXE after the first paylink, so skip its recompute.
  await registerContractInPXE(wallet.pxe, instance, artifact)

  const pxe = wallet.pxe as unknown as {
    addressStore?: { addCompleteAddress: (address: CompleteAddress) => Promise<boolean> }
    keyStore?: PatchedKeyStore
  }
  if (!pxe.addressStore || !pxe.keyStore) {
    throw new Error("PXE explicit paylink key registration is unavailable")
  }

  await pxe.addressStore.addCompleteAddress(completeAddress)
  patchKeyStore(pxe.keyStore)
  pxe.keyStore[PAYLINK_KEY_ACCOUNTS]!.set(instance.address.toString(), keySet)

  return completeAddress
}

async function buildPaylinkKeySet(
  completeAddress: CompleteAddress,
  keyMaterial: PaylinkKeyMaterial,
): Promise<PaylinkKeySet> {
  const masterNullifierHidingKey = deriveMasterNullifierHidingSecretKey(keyMaterial.secretKey)
  const masterIncomingViewingSecretKey = deriveMasterIncomingViewingSecretKey(keyMaterial.secretKey)
  const masterOutgoingViewingSecretKey = deriveMasterOutgoingViewingSecretKey(keyMaterial.secretKey)
  const masterTaggingSecretKey = keyMaterial.taggingSecret
    ? derivePaylinkTaggingSecretKey(keyMaterial.taggingSecret)
    : undefined

  // v5 PublicKeys stores hashes for npk/ovpk/tpk and the raw point only for ivpk.
  const pk = keyMaterial.publicKeys
  const npkPoint = await derivePublicKeyFromSecretKey(masterNullifierHidingKey)
  const ivpkPoint = await derivePublicKeyFromSecretKey(masterIncomingViewingSecretKey)
  const ovpkPoint = await derivePublicKeyFromSecretKey(masterOutgoingViewingSecretKey)
  const tpkPoint = masterTaggingSecretKey
    ? await derivePublicKeyFromSecretKey(masterTaggingSecretKey)
    : undefined

  await assertHashMatches("npk_m", npkPoint, pk.npkMHash)
  assertPointMatches("ivpk_m", ivpkPoint, pk.ivpkM)
  await assertHashMatches("ovpk_m", ovpkPoint, pk.ovpkMHash)
  if (tpkPoint) {
    await assertHashMatches("tpk_m", tpkPoint, pk.tpkMHash)
  }

  return {
    completeAddress,
    publicKeys: keyMaterial.publicKeys,
    masterNullifierHidingKey,
    masterIncomingViewingSecretKey,
    masterOutgoingViewingSecretKey,
    masterTaggingSecretKey,
    masterPublicKeys: { n: npkPoint, iv: ivpkPoint, ov: ovpkPoint, t: tpkPoint },
  }
}

function assertPointMatches(label: string, derived: PublicKey, expected: PublicKey) {
  if (!derived.equals(expected)) {
    throw new Error(`Paylink ${label} does not match the supplied secret material`)
  }
}

async function assertHashMatches(label: string, derived: PublicKey, expectedHash: Fr) {
  if (!(await hashPublicKey(derived)).equals(expectedHash)) {
    throw new Error(`Paylink ${label} does not match the supplied secret material`)
  }
}

function patchKeyStore(keyStore: PatchedKeyStore) {
  if (keyStore[PAYLINK_KEY_ACCOUNTS]) return

  keyStore[PAYLINK_KEY_ACCOUNTS] = new Map()
  keyStore[PAYLINK_KEY_ORIGINALS] = {
    getAccounts: keyStore.getAccounts,
    hasAccount: keyStore.hasAccount,
    getMasterIncomingViewingSecretKey: keyStore.getMasterIncomingViewingSecretKey,
    getAppOutgoingViewingSecretKey: keyStore.getAppOutgoingViewingSecretKey,
    getMasterNullifierPublicKey: keyStore.getMasterNullifierPublicKey,
    getMasterIncomingViewingPublicKey: keyStore.getMasterIncomingViewingPublicKey,
    getMasterOutgoingViewingPublicKey: keyStore.getMasterOutgoingViewingPublicKey,
    getMasterTaggingPublicKey: keyStore.getMasterTaggingPublicKey,
    getMasterSecretKey: keyStore.getMasterSecretKey,
    getKeyValidationRequest: keyStore.getKeyValidationRequest,
    accountHasKey: keyStore.accountHasKey,
  }

  keyStore.getAccounts = async function (this: PatchedKeyStore) {
    const originals = this[PAYLINK_KEY_ORIGINALS]!
    const accounts = await originals.getAccounts.call(this)
    for (const keySet of this[PAYLINK_KEY_ACCOUNTS]!.values()) {
      if (!accounts.some((account) => account.equals(keySet.completeAddress.address))) {
        accounts.push(keySet.completeAddress.address)
      }
    }
    return accounts
  }

  keyStore.hasAccount = async function (this: PatchedKeyStore, account: AztecAddress) {
    if (findByAddress(this, account)) return true
    return this[PAYLINK_KEY_ORIGINALS]!.hasAccount.call(this, account)
  }

  keyStore.getMasterIncomingViewingSecretKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.masterIncomingViewingSecretKey ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterIncomingViewingSecretKey.call(this, account))
    )
  }

  keyStore.getAppOutgoingViewingSecretKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
    app: AztecAddress,
  ) {
    const keySet = findByAddress(this, account)
    if (keySet) return computeAppSecretKey(keySet.masterOutgoingViewingSecretKey, app, "ov")
    return this[PAYLINK_KEY_ORIGINALS]!.getAppOutgoingViewingSecretKey.call(this, account, app)
  }

  keyStore.getMasterNullifierPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.masterPublicKeys.n ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterNullifierPublicKey.call(this, account))
    )
  }

  keyStore.getMasterIncomingViewingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.masterPublicKeys.iv ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterIncomingViewingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterOutgoingViewingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.masterPublicKeys.ov ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterOutgoingViewingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterTaggingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.masterPublicKeys.t ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterTaggingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterSecretKey = async function (this: PatchedKeyStore, pkMHash: Fr) {
    const match = await findByPublicKeyHash(this, pkMHash)
    if (match) return secretKeyForPrefix(match.keySet, match.prefix)
    return this[PAYLINK_KEY_ORIGINALS]!.getMasterSecretKey.call(this, pkMHash)
  }

  keyStore.getKeyValidationRequest = async function (
    this: PatchedKeyStore,
    pkMHash: Fr,
    contractAddress: AztecAddress,
  ) {
    const match = await findByPublicKeyHash(this, pkMHash)
    if (match) {
      const skM = secretKeyForPrefix(match.keySet, match.prefix)
      // v5 KeyValidationRequest takes the master-key HASH, not the point — and
      // the incoming `pkMHash` (which findByPublicKeyHash matched on) IS it.
      return new KeyValidationRequest(
        pkMHash,
        await computeAppSecretKey(skM, contractAddress, match.prefix),
      )
    }
    return this[PAYLINK_KEY_ORIGINALS]!.getKeyValidationRequest.call(this, pkMHash, contractAddress)
  }

  keyStore.accountHasKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
    pkMHash: Fr,
  ) {
    const keySet = findByAddress(this, account)
    if (keySet) {
      for (const prefix of KEY_PREFIXES) {
        const pk = publicKeyForPrefix(keySet, prefix)
        if (pk && (await hashPublicKey(pk)).equals(pkMHash)) return true
      }
      return false
    }
    return this[PAYLINK_KEY_ORIGINALS]!.accountHasKey.call(this, account, pkMHash)
  }
}

function findByAddress(
  keyStore: PatchedKeyStore,
  account: AztecAddress,
): PaylinkKeySet | undefined {
  return keyStore[PAYLINK_KEY_ACCOUNTS]?.get(account.toString())
}

async function findByPublicKeyHash(
  keyStore: PatchedKeyStore,
  pkMHash: Fr,
): Promise<{ keySet: PaylinkKeySet; prefix: KeyPrefix } | undefined> {
  for (const keySet of keyStore[PAYLINK_KEY_ACCOUNTS]?.values() ?? []) {
    for (const prefix of KEY_PREFIXES) {
      const pk = publicKeyForPrefix(keySet, prefix)
      if (pk && (await hashPublicKey(pk)).equals(pkMHash)) {
        return { keySet, prefix }
      }
    }
  }
  return undefined
}

function publicKeyForPrefix(keySet: PaylinkKeySet, prefix: KeyPrefix): PublicKey | undefined {
  return keySet.masterPublicKeys[prefix]
}

function secretKeyForPrefix(keySet: PaylinkKeySet, prefix: KeyPrefix): GrumpkinScalar {
  switch (prefix) {
    case "n":
      return keySet.masterNullifierHidingKey
    case "iv":
      return keySet.masterIncomingViewingSecretKey
    case "ov":
      return keySet.masterOutgoingViewingSecretKey
    case "t":
      if (!keySet.masterTaggingSecretKey) {
        throw new Error("Paylink tagging secret is not available in this PXE")
      }
      return keySet.masterTaggingSecretKey
  }
}
