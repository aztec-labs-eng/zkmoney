import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  CompleteAddress,
  computePartialAddress,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys, deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

/** The program constants that sit in a Vault's address preimage (design.md 2.3). */
export interface CardVaultConstants {
  token: AztecAddress
  pca: AztecAddress
  recordRegistry: AztecAddress
  cosignerRegistry: AztecAddress
  /** Base units per UTC day a Vault can pay out on records. */
  rateCap: bigint
}

/** A Vault the wallet can name: its counter, keys and contract instance. */
export interface CardVaultHandle {
  index: number
  secret: Fr
  instance: ContractInstanceWithAddress
  address: AztecAddress
}

/** The arguments of the Vault's `constructor`, in the order of its address preimage. */
export const vaultConstructorArgs = (c: CardVaultConstants): unknown[] => [
  c.token,
  c.pca,
  c.recordRegistry,
  c.cosignerRegistry,
  c.rateCap,
]

/**
 * The Vault of one counter. It has no deployer in its preimage, its keys come from `secret`, and
 * its salt from the account secret, so the address depends on `msk`, `index` and the constants.
 */
export async function cardVaultHandle(
  artifact: ContractArtifact,
  constants: CardVaultConstants,
  seed: { index: number; secret: Fr; salt: Fr },
): Promise<CardVaultHandle> {
  const { publicKeys } = await deriveKeys(seed.secret)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: vaultConstructorArgs(constants),
    constructorArtifact: "constructor",
    salt: seed.salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
  return { index: seed.index, secret: seed.secret, instance, address: instance.address }
}

/**
 * The spend metadata the enclave needs for a note the Vault owns: its address preimage and its
 * master nullifier hiding key, both from the Vault secret.
 */
export async function cardVaultSpendMetadata(
  vault: CardVaultHandle,
  creationTxHash: SpendMetadata["creationTxHash"],
): Promise<SpendMetadata> {
  const { publicKeys } = await deriveKeys(vault.secret)
  return {
    creationTxHash,
    ownerAddressPreimage: await CompleteAddress.create(
      vault.address,
      publicKeys,
      await computePartialAddress(vault.instance),
    ),
    masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(vault.secret),
  }
}

/**
 * A resolver for a batch that spends both the user's notes and the Vault's: a note the Vault owns
 * gets the Vault's metadata, any other the user's `fallback`.
 */
export function cardVaultResolver(
  vault: CardVaultHandle,
  fallback: SpendMetadataResolver | undefined,
): SpendMetadataResolver {
  return async (nullified) => {
    if (nullified.owner.equals(vault.address))
      return cardVaultSpendMetadata(vault, nullified.creationTxHash)
    if (!fallback) throw new Error("No spend metadata resolver for a note the Vault does not own")
    return fallback(nullified)
  }
}
