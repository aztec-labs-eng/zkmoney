import type { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type {
  DepositSpendMetadataResolver,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

/**
 * The metadata the TEE checks a spend against, for any account: the owner's address preimage and
 * its master nullifier hiding key, which only `secretKey`'s holder derives. Each resolver refuses a
 * note or a deposit claim of another account, which guards against wiring the wrong account.
 */
export async function accountSpendMetadataResolvers(
  secretKey: Fr,
  completeAddress: CompleteAddress,
): Promise<{ spend: SpendMetadataResolver; deposit: DepositSpendMetadataResolver }> {
  const { masterNullifierHidingSecretKey: masterNullifierHidingKey } = await deriveKeys(secretKey)
  const owner = completeAddress.address
  return {
    spend: async (nullified) => {
      if (!nullified.owner.equals(owner)) {
        throw new Error(
          `[accountSpendMetadataResolvers] Owner mismatch: nullified note owner ${nullified.owner} != account address ${owner}`,
        )
      }
      return {
        creationTxHash: nullified.creationTxHash,
        ownerAddressPreimage: completeAddress,
        masterNullifierHidingKey,
      }
    },
    deposit: async (recipient) => {
      if (!recipient.equals(owner)) {
        throw new Error(
          `[accountSpendMetadataResolvers] Recipient mismatch: deposit claim recipient ${recipient} != account address ${owner}`,
        )
      }
      return { ownerAddressPreimage: completeAddress, masterNullifierHidingKey }
    },
  }
}
