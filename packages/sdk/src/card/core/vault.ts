// The user's Vault and Credit Pocket: their addresses, the instances that the wallet registers in its PXE, and the
// registration that the Card System reads. Both contracts deploy from the account secret alone (no deployer), so a
// new device finds the same addresses. The constructors match `packages/chain/src/contracts.ts` of the zkmoney-card
// repo.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CompleteAddress,
  computePartialAddress,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { vaultSecretsOf, type VaultSecrets } from "./keys.js"
import type { CardProgramConfig } from "./types.js"

/** The Vault constructor arguments, in order. They fix the address. */
export type VaultParams = {
  ownerHash: Fr
  token: AztecAddress
  batcher: AztecAddress
  registry: AztecAddress
}

/** The part of a deployment that does not depend on the user. */
export type VaultConstants = Omit<VaultParams, "ownerHash">

export type CardArtifacts = { vault: ContractArtifact; pocket: ContractArtifact }

/** The Vault constants of the deployment, from `GET /v1/config`. */
export function vaultConstantsOf(config: CardProgramConfig): VaultConstants {
  return {
    token: AztecAddress.fromStringUnsafe(config.token),
    batcher: AztecAddress.fromStringUnsafe(config.batcher),
    registry: AztecAddress.fromStringUnsafe(config.registry),
  }
}

export const vaultConstructorArgs = (p: VaultParams) => [p.ownerHash, p.token, p.batcher, p.registry]

export async function vaultInstanceOf(
  artifact: ContractArtifact,
  params: VaultParams,
  secretKey: Fr,
  salt: Fr,
): Promise<ContractInstanceWithAddress> {
  const { publicKeys } = await deriveKeys(secretKey)
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: vaultConstructorArgs(params),
    constructorArtifact: "constructor",
    salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
}

export async function pocketInstanceOf(
  artifact: ContractArtifact,
  vault: AztecAddress,
  constants: VaultConstants,
  secretKey: Fr,
  salt: Fr,
): Promise<ContractInstanceWithAddress> {
  const { publicKeys } = await deriveKeys(secretKey)
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: [vault, constants.token, constants.batcher],
    constructorArtifact: "constructor",
    salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
}

/** Vault `index` of an account, ready to use: its secrets and both instances. */
export type VaultHandle = {
  index: number
  secrets: VaultSecrets
  params: VaultParams
  instance: ContractInstanceWithAddress
  address: AztecAddress
  pocket: { instance: ContractInstanceWithAddress; address: AztecAddress }
}

export async function vaultHandleOf(
  artifacts: CardArtifacts,
  constants: VaultConstants,
  msk: Fr,
  index: number,
): Promise<VaultHandle> {
  const secrets = await vaultSecretsOf(msk, index)
  const params: VaultParams = { ...constants, ownerHash: secrets.ownerHash }
  const instance = await vaultInstanceOf(artifacts.vault, params, secrets.secretKey, secrets.salt)
  const pocket = await pocketInstanceOf(
    artifacts.pocket,
    instance.address,
    constants,
    secrets.pocketSecretKey,
    secrets.pocketSalt,
  )
  return {
    index,
    secrets,
    params,
    instance,
    address: instance.address,
    pocket: { instance: pocket, address: pocket.address },
  }
}

/** The six privacy keys of an address: the keys that read its notes. The two signing keys are public. */
async function privacyKeysOf(secretKey: Fr) {
  const keys = await deriveKeys(secretKey)
  return {
    masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
    masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
    masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
    masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
    masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey.toString(),
    masterFallbackPublicKey: keys.masterFallbackPublicKey.toString(),
  }
}

/**
 * The `keys` field of `POST /v1/vaults/register`: both instances and the privacy keys of both addresses, as
 * `encodeRegistration` of the e2e driver writes it. It holds neither the Vault secret key nor the owner secret.
 */
export async function encodeRegistration(handle: VaultHandle): Promise<string> {
  return JSON.stringify({
    vault: JSON.parse(jsonStringify(handle.instance)),
    pocket: JSON.parse(jsonStringify(handle.pocket.instance)),
    vaultKeys: await privacyKeysOf(handle.secrets.secretKey),
    pocketKeys: await privacyKeysOf(handle.secrets.pocketSecretKey),
  })
}

export async function vaultRegistrationOf(handle: VaultHandle, cardId: string) {
  return {
    vault: handle.address.toString(),
    pocket: handle.pocket.address.toString(),
    keys: await encodeRegistration(handle),
    cardId,
  }
}

/** The spend metadata of notes that an address owns, which the TEE needs to sign a spend of them. */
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
