import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { buildPaylinkCompleteAddress } from "../paylink/escrow/paylinkKeys.js"
import type { VaultKeyMaterial } from "./vaultKeys.js"

/**
 * The spend metadata of a note that the Vault owns. The Vault holds its own keys, so the TEE gets the
 * Vault's address preimage and its nullifier hiding key. The token marks every settled note with its
 * creation transaction, so the note's own `creationTxHash` anchors it.
 */
export function makeVaultSpendMetadataResolver(
  instance: ContractInstanceWithAddress,
  keys: Pick<VaultKeyMaterial, "secretKey" | "publicKeys">,
): SpendMetadataResolver {
  return async (nullified) => {
    if (!nullified.owner.equals(instance.address)) {
      throw new Error(
        `[vaultSpendMetadataResolver] unexpected nullification owner ${nullified.owner.toString()}; only Vault ${instance.address.toString()} is supported`,
      )
    }
    if (nullified.creationTxHash.equals(TxHash.zero())) {
      throw new Error("[vaultSpendMetadataResolver] the Vault's note has no creation tx: it is not settled")
    }
    return {
      creationTxHash: nullified.creationTxHash,
      ownerAddressPreimage: await buildPaylinkCompleteAddress(instance, keys.publicKeys),
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(keys.secretKey),
    }
  }
}

/** Notes of the Vault go to its resolver, every other note to the user's. */
export function composeSpendMetadataResolvers(
  vault: AztecAddress,
  vaultResolver: SpendMetadataResolver,
  user: SpendMetadataResolver,
): SpendMetadataResolver {
  return (nullified) => (nullified.owner.equals(vault) ? vaultResolver(nullified) : user(nullified))
}
