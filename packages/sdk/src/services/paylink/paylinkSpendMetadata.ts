import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { CompleteAddress } from "@aztec/stdlib/contract"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { deriveKeys } from "@aztec/stdlib/keys"
import {
  buildPaylinkCompleteAddress,
  derivePaylinkSpendKeys,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

/**
 * Build a `SpendMetadataResolver` for a paylink-contract-owned note.
 *
 * The paylink contract holds the locked funds between deposit and claim/refund.
 * To nullify that note, oxide's TEE needs `SpendMetadata` derived from the
 * paylink contract's `secret` (which gates the URL — only someone with the
 * paylink URL can compute these keys). The resolver accepts the
 * `NullificationEffectData` produced by the simulated outer call and returns
 * the deposit's `creationTxHash`, the paylink contract's complete address,
 * and the master-nullifier-hiding key derived from the paylink secret.
 *
 * @param paylinkSecret - The `secret: Fr` returned by `getContractInstance`
 *                        (and recovered from the URL ciphertext on the claim/refund side).
 * @param paylinkInstance - The reconstructed contract instance whose address
 *                          must match `nullified.owner` for the asserted note.
 * @param depositTxHash - The tx hash from `paylinkParams.txHash` — anchors
 *                        the note to its creation event. Overrides
 *                        `nullified.creationTxHash` (which may be `TxHash.zero()`
 *                        if the paylink contract hasn't synced the note yet).
 */
export function makePaylinkSpendMetadataResolver(
  paylinkSecret: Fr,
  paylinkInstance: ContractInstanceWithAddress,
  depositTxHash: TxHash,
  paylinkKeys?: PaylinkKeyMaterial,
): SpendMetadataResolver {
  return async (nullified) => {
    // The only nullified note during claim/refund is the paylink-contract-owned
    // balance note. If the simulation surfaces anything else, the caller's
    // assumptions are wrong — fail loudly rather than handing back stale keys.
    if (!nullified.owner.equals(paylinkInstance.address)) {
      throw new Error(
        `[paylinkSpendMetadataResolver] Unexpected nullification owner ${nullified.owner.toString()}; only paylink contract ${paylinkInstance.address.toString()} is supported. ` +
          `If a paylink flow now spends notes from another owner, compose this resolver with one for that owner.`,
      )
    }
    return buildPaylinkSpendMetadata({
      paylinkSecret,
      paylinkInstance,
      creationTxHash: depositTxHash,
      paylinkKeys,
    })
  }
}

/**
 * Mirror of `buildSpendMetadata` from `@oxide/oxide-client` but for a
 * paylink-contract-owned note instead of a Schnorr account. Custom-key links
 * recover the address from public keys while the live TEE spend authorizes
 * through the nullifier-hiding key.
 */
async function buildPaylinkSpendMetadata(input: {
  paylinkSecret: Fr
  paylinkInstance: ContractInstanceWithAddress
  creationTxHash: TxHash
  paylinkKeys?: PaylinkKeyMaterial
}): Promise<SpendMetadata> {
  if (input.paylinkKeys) {
    const keys = derivePaylinkSpendKeys(input.paylinkKeys)
    const ownerAddressPreimage = await buildPaylinkCompleteAddress(
      input.paylinkInstance,
      input.paylinkKeys.publicKeys,
    )

    return {
      creationTxHash: input.creationTxHash,
      ownerAddressPreimage,
      masterNullifierHidingKey: keys.masterNullifierHidingKey,
      masterTaggingSecretKey: keys.masterTaggingSecretKey,
    }
  }

  const keys = await deriveKeys(input.paylinkSecret)
  const ownerAddressPreimage = await CompleteAddress.fromSecretKeyAndInstance(
    input.paylinkSecret,
    input.paylinkInstance,
  )

  return {
    creationTxHash: input.creationTxHash,
    ownerAddressPreimage,
    masterNullifierHidingKey: keys.masterNullifierHidingKey,
    masterTaggingSecretKey: keys.masterTaggingSecretKey,
  }
}
