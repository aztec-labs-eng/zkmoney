// The user's Vault: its address, deployment, registration in the PXE, and each call the wallet sends to it. A Vault
// call that moves tokens goes through the wallet's TEE flow as an `outerCall` operation, as a paylink escrow does.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { vaultSecretsOf, type VaultSecrets } from "./keys.js"
import type { CardProgramConfig, VaultRegistration } from "./types.js"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CompleteAddress,
  computePartialAddress,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"

/** The Vault constructor arguments. They fix the address. */
export type VaultParams = {
  ownerHash: Fr
  token: AztecAddress
  batcher: AztecAddress
  registry: AztecAddress
  rateCap: bigint
  maxTransfer: bigint
  exitDelay: bigint
  requestWindow: bigint
}

/** `VaultParams` as the JSON that the config and the registration carry: bigints as decimals, fields as hex. */
export type VaultParamsWire = {
  ownerHash: string
  token: string
  batcher: string
  registry: string
  rateCap: string
  maxTransfer: string
  exitDelay: string
  requestWindow: string
}

/** The program constants of a Vault, which the config gives and which do not depend on the user. */
export type VaultConstants = Omit<VaultParams, "ownerHash">

/** The Vault constants of the program, from the Ledger API's `GET /v1/config`. */
export function vaultConstantsOf(config: CardProgramConfig): VaultConstants {
  return {
    token: AztecAddress.fromStringUnsafe(config.token),
    batcher: AztecAddress.fromStringUnsafe(config.batcher),
    registry: AztecAddress.fromStringUnsafe(config.registry),
    rateCap: BigInt(config.vaultParams.rateCap),
    maxTransfer: BigInt(config.vaultParams.maxTransfer),
    exitDelay: BigInt(config.vaultParams.exitDelay),
    requestWindow: BigInt(config.vaultParams.requestWindow),
  }
}

export function vaultParamsToWire(params: VaultParams): VaultParamsWire {
  return {
    ownerHash: params.ownerHash.toString(),
    token: params.token.toString(),
    batcher: params.batcher.toString(),
    registry: params.registry.toString(),
    rateCap: params.rateCap.toString(),
    maxTransfer: params.maxTransfer.toString(),
    exitDelay: params.exitDelay.toString(),
    requestWindow: params.requestWindow.toString(),
  }
}

export function constructorArg(p: VaultParams) {
  return {
    owner_hash: p.ownerHash,
    token: p.token,
    batcher: p.batcher,
    registry: p.registry,
    rate_cap: p.rateCap,
    max_transfer: p.maxTransfer,
    exit_delay: p.exitDelay,
    request_window: p.requestWindow,
  }
}

/**
 * The Vault instance is a function of its secret, salt and params only: it has no deployer. The wallet finds a
 * Vault from the account secret alone.
 */
export async function vaultInstanceOf(
  artifact: ContractArtifact,
  params: VaultParams,
  secretKey: Fr,
  salt: Fr,
): Promise<ContractInstanceWithAddress> {
  const { publicKeys } = await deriveKeys(secretKey)
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: [constructorArg(params)],
    constructorArtifact: "constructor",
    salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
}

/** Vault `index` of an account, ready to use: its secrets, instance and parameters. */
export type VaultHandle = {
  index: number
  secrets: VaultSecrets
  params: VaultParams
  instance: ContractInstanceWithAddress
  address: AztecAddress
}

export async function vaultHandleOf(
  artifact: ContractArtifact,
  constants: VaultConstants,
  msk: Fr,
  index: number,
): Promise<VaultHandle> {
  const secrets = await vaultSecretsOf(msk, index)
  const params: VaultParams = { ...constants, ownerHash: secrets.ownerHash }
  const instance = await vaultInstanceOf(artifact, params, secrets.secretKey, secrets.salt)
  return { index, secrets, params, instance, address: instance.address }
}

/** What the Settler needs to rebuild the Vault address and read its notes. It never gets the owner secret. */
export async function vaultRegistrationOf(
  handle: VaultHandle,
  card: { cardId: string; cardSalt: Fr },
): Promise<VaultRegistration> {
  const keys = await deriveKeys(handle.secrets.secretKey)
  return {
    vault: handle.address.toString(),
    params: vaultParamsToWire(handle.params),
    salt: handle.secrets.salt.toString(),
    publicKeys: keys.publicKeys.toString(),
    privacyKeys: {
      masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
      masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
      masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
      masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
      masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey.toString(),
      masterFallbackPublicKey: keys.masterFallbackPublicKey.toString(),
      nhk: keys.masterNullifierHidingSecretKey.toString(),
      ivsk: keys.masterIncomingViewingSecretKey.toString(),
      ovsk: keys.masterOutgoingViewingSecretKey.toString(),
      tsk: keys.masterTaggingSecretKey.toString(),
      msgPk: keys.masterMessageSigningPublicKey.toString(),
      fbPk: keys.masterFallbackPublicKey.toString(),
    },
    cardId: card.cardId,
    cardSalt: card.cardSalt.toString(),
  }
}

/** The spend metadata of notes that the Vault owns, which the TEE needs to sign a spend of them. */
export async function vaultSpendMetadata(handle: VaultHandle) {
  const keys = await deriveKeys(handle.secrets.secretKey)
  return {
    ownerAddressPreimage: await CompleteAddress.fromPublicKeysAndPartialAddress(
      handle.instance.publicKeys,
      await computePartialAddress(handle.instance),
    ),
    masterNullifierHidingKey: keys.masterNullifierHidingSecretKey,
  }
}
