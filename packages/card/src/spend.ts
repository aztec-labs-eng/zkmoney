// What the Oxide enclave needs to sign a spend of a Vault's notes (the Vault is a contract that owns its own keys).
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CompleteAddress,
  computePartialAddress,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

/**
 * Resolves a nullified note to its spend metadata. A note of the Vault gets the Vault's address preimage and its master
 * nullifier hiding key. Any other note goes to `fallback`, the account's own resolver.
 */
export async function vaultSpendResolver(
  instance: ContractInstanceWithAddress,
  vaultSecret: Fr,
  fallback: SpendMetadataResolver,
): Promise<SpendMetadataResolver> {
  const { masterNullifierHidingSecretKey } = await deriveKeys(vaultSecret)
  const ownerAddressPreimage = await CompleteAddress.fromPublicKeysAndPartialAddress(
    instance.publicKeys,
    await computePartialAddress(instance),
  )
  return async (nullified): Promise<SpendMetadata> => {
    if (!nullified.owner.equals(instance.address)) return fallback(nullified)
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage,
      masterNullifierHidingKey: masterNullifierHidingSecretKey,
    }
  }
}
