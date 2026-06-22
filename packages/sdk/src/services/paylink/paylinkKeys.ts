import { ContractArtifact } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { DomainSeparator } from "@aztec/constants"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CompleteAddress,
  ContractInstanceWithAddress,
  computePartialAddress,
} from "@aztec/stdlib/contract"
import { KeyValidationRequest } from "@aztec/stdlib/kernel"
import {
  PublicKeys,
  computeAppSecretKey,
  deriveMasterIncomingViewingSecretKey,
  deriveMasterNullifierHidingKey,
  deriveMasterOutgoingViewingSecretKey,
  derivePublicKeyFromSecretKey,
  type KeyPrefix,
  type PublicKey,
} from "@aztec/stdlib/keys"
import { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

export interface PaylinkKeyMaterial {
  publicKeys: PublicKeys
  secretKey: Fr
  taggingSecret?: Fr
}

export interface PaylinkDerivedKeyMaterial extends PaylinkKeyMaterial {
  taggingSecret: Fr
}

type PaylinkKeySet = {
  completeAddress: CompleteAddress
  publicKeys: PublicKeys
  masterNullifierHidingKey: GrumpkinScalar
  masterIncomingViewingSecretKey: GrumpkinScalar
  masterOutgoingViewingSecretKey: GrumpkinScalar
  masterTaggingSecretKey?: GrumpkinScalar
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
  getMasterSecretKey: (pkM: PublicKey) => Promise<GrumpkinScalar>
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

export async function derivePaylinkKeys(
  input: { secretKey?: Fr; taggingSecret?: Fr } = {},
): Promise<PaylinkDerivedKeyMaterial> {
  const secretKey = input.secretKey ?? Fr.random()
  const taggingSecret = input.taggingSecret ?? Fr.random()

  const masterTaggingSecretKey = derivePaylinkTaggingSecretKey(taggingSecret)
  const taggingPublicKey = await derivePublicKeyFromSecretKey(masterTaggingSecretKey)
  const publicKeys = await reconstructPaylinkPublicKeys(secretKey, taggingPublicKey)

  return {
    publicKeys,
    secretKey,
    taggingSecret,
  }
}

/**
 * Rebuild the full paylink `PublicKeys` from `secret` plus the one key that
 * can't be derived from it. The nullifier, incoming-viewing, and outgoing-viewing
 * master keys are pure functions of `secret`; only the tagging key comes from a
 * separate tagging secret, so it is the sole key a share link has to carry.
 */
export async function reconstructPaylinkPublicKeys(
  secretKey: Fr,
  taggingPublicKey: PublicKey,
): Promise<PublicKeys> {
  return new PublicKeys(
    await derivePublicKeyFromSecretKey(deriveMasterNullifierHidingKey(secretKey)),
    await derivePublicKeyFromSecretKey(deriveMasterIncomingViewingSecretKey(secretKey)),
    await derivePublicKeyFromSecretKey(deriveMasterOutgoingViewingSecretKey(secretKey)),
    taggingPublicKey,
  )
}

export function derivePaylinkTaggingSecretKey(taggingSecret: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([taggingSecret, DomainSeparator.TSK_M])
}

export function derivePaylinkSpendKeys(keyMaterial: PaylinkKeyMaterial): {
  masterNullifierHidingKey: GrumpkinScalar
  masterTaggingSecretKey: GrumpkinScalar
} {
  return {
    masterNullifierHidingKey: deriveMasterNullifierHidingKey(keyMaterial.secretKey),
    masterTaggingSecretKey: derivePaylinkTaggingSecretKey(
      keyMaterial.taggingSecret ?? keyMaterial.secretKey,
    ),
  }
}

export async function buildPaylinkCompleteAddress(
  instance: ContractInstanceWithAddress,
  publicKeys: PublicKeys,
): Promise<CompleteAddress> {
  return CompleteAddress.create(instance.address, publicKeys, await computePartialAddress(instance))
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

  await wallet.registerContract(instance, artifact)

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
  const masterNullifierHidingKey = deriveMasterNullifierHidingKey(keyMaterial.secretKey)
  const masterIncomingViewingSecretKey = deriveMasterIncomingViewingSecretKey(keyMaterial.secretKey)
  const masterOutgoingViewingSecretKey = deriveMasterOutgoingViewingSecretKey(keyMaterial.secretKey)
  const masterTaggingSecretKey = keyMaterial.taggingSecret
    ? derivePaylinkTaggingSecretKey(keyMaterial.taggingSecret)
    : undefined

  assertPublicKeyMatches(
    "npk_m",
    await derivePublicKeyFromSecretKey(masterNullifierHidingKey),
    keyMaterial.publicKeys.masterNullifierPublicKey,
  )
  assertPublicKeyMatches(
    "ivpk_m",
    await derivePublicKeyFromSecretKey(masterIncomingViewingSecretKey),
    keyMaterial.publicKeys.masterIncomingViewingPublicKey,
  )
  assertPublicKeyMatches(
    "ovpk_m",
    await derivePublicKeyFromSecretKey(masterOutgoingViewingSecretKey),
    keyMaterial.publicKeys.masterOutgoingViewingPublicKey,
  )
  if (masterTaggingSecretKey) {
    assertPublicKeyMatches(
      "tpk_m",
      await derivePublicKeyFromSecretKey(masterTaggingSecretKey),
      keyMaterial.publicKeys.masterTaggingPublicKey,
    )
  }

  return {
    completeAddress,
    publicKeys: keyMaterial.publicKeys,
    masterNullifierHidingKey,
    masterIncomingViewingSecretKey,
    masterOutgoingViewingSecretKey,
    masterTaggingSecretKey,
  }
}

function assertPublicKeyMatches(label: string, derived: PublicKey, expected: PublicKey) {
  if (!derived.equals(expected)) {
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
      findByAddress(this, account)?.publicKeys.masterNullifierPublicKey ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterNullifierPublicKey.call(this, account))
    )
  }

  keyStore.getMasterIncomingViewingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.publicKeys.masterIncomingViewingPublicKey ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterIncomingViewingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterOutgoingViewingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.publicKeys.masterOutgoingViewingPublicKey ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterOutgoingViewingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterTaggingPublicKey = async function (
    this: PatchedKeyStore,
    account: AztecAddress,
  ) {
    return (
      findByAddress(this, account)?.publicKeys.masterTaggingPublicKey ??
      (await this[PAYLINK_KEY_ORIGINALS]!.getMasterTaggingPublicKey.call(this, account))
    )
  }

  keyStore.getMasterSecretKey = async function (this: PatchedKeyStore, pkM: PublicKey) {
    const match = findByPublicKey(this, pkM)
    if (match) return secretKeyForPrefix(match.keySet, match.prefix)
    return this[PAYLINK_KEY_ORIGINALS]!.getMasterSecretKey.call(this, pkM)
  }

  keyStore.getKeyValidationRequest = async function (
    this: PatchedKeyStore,
    pkMHash: Fr,
    contractAddress: AztecAddress,
  ) {
    const match = await findByPublicKeyHash(this, pkMHash)
    if (match) {
      const pkM = publicKeyForPrefix(match.keySet, match.prefix)
      const skM = secretKeyForPrefix(match.keySet, match.prefix)
      return new KeyValidationRequest(
        pkM,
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
        if ((await publicKeyForPrefix(keySet, prefix).hash()).equals(pkMHash)) return true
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

function findByPublicKey(
  keyStore: PatchedKeyStore,
  pkM: PublicKey,
): { keySet: PaylinkKeySet; prefix: KeyPrefix } | undefined {
  for (const keySet of keyStore[PAYLINK_KEY_ACCOUNTS]?.values() ?? []) {
    for (const prefix of KEY_PREFIXES) {
      if (publicKeyForPrefix(keySet, prefix).equals(pkM)) return { keySet, prefix }
    }
  }
  return undefined
}

async function findByPublicKeyHash(
  keyStore: PatchedKeyStore,
  pkMHash: Fr,
): Promise<{ keySet: PaylinkKeySet; prefix: KeyPrefix } | undefined> {
  for (const keySet of keyStore[PAYLINK_KEY_ACCOUNTS]?.values() ?? []) {
    for (const prefix of KEY_PREFIXES) {
      if ((await publicKeyForPrefix(keySet, prefix).hash()).equals(pkMHash)) {
        return { keySet, prefix }
      }
    }
  }
  return undefined
}

function publicKeyForPrefix(keySet: PaylinkKeySet, prefix: KeyPrefix): PublicKey {
  switch (prefix) {
    case "n":
      return keySet.publicKeys.masterNullifierPublicKey
    case "iv":
      return keySet.publicKeys.masterIncomingViewingPublicKey
    case "ov":
      return keySet.publicKeys.masterOutgoingViewingPublicKey
    case "t":
      return keySet.publicKeys.masterTaggingPublicKey
  }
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
