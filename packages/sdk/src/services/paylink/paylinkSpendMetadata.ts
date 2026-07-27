import { TxHash } from "@aztec/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { deriveMasterNullifierHidingSecretKey } from "@aztec/stdlib/keys"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import {
  buildPaylinkCompleteAddress,
  derivePaylinkTaggingSecretKey,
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
 * To nullify that note, oxide's TEE needs the paylink contract's `CompleteAddress`
 * (rebuilt from the link's public keys) and its master-nullifier-hiding key
 * (derived from the link's `secret`). The resolver fails loudly if the simulated
 * call nullifies anything other than the paylink contract's own note.
 *
 * @param paylinkInstance - The reconstructed contract instance whose address must
 *                          match `nullified.owner` for the asserted note.
 * @param depositTxHash - The tx hash from `paylinkParams.txHash` — anchors the
 *                        note to its creation event. Overrides
 *                        `nullified.creationTxHash` (which may be `TxHash.zero()`
 *                        if the paylink contract hasn't synced the note yet).
 * @param paylinkKeys - Reconstructed key material. The link-only claim path has
 *                      `secret` + the tagging public key (no tagging secret); the
 *                      creator's refund path additionally carries the tagging
 *                      secret, which is what the escape door needs.
 */
export function makePaylinkSpendMetadataResolver(
  paylinkInstance: ContractInstanceWithAddress,
  depositTxHash: TxHash,
  paylinkKeys: PaylinkKeyMaterial,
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
      paylinkInstance,
      creationTxHash: depositTxHash,
      paylinkKeys,
    })
  }
}

/**
 * Mirror of `buildSpendMetadata` from `@oxide/oxide-client` but for a
 * paylink-contract-owned note instead of a Schnorr account. The address comes
 * from the link's public keys; the live TEE spend authorizes through the
 * nullifier-hiding key derived from the link's `secret`.
 */
async function buildPaylinkSpendMetadata(input: {
  paylinkInstance: ContractInstanceWithAddress
  creationTxHash: TxHash
  paylinkKeys: PaylinkKeyMaterial
}): Promise<SpendMetadata> {
  const ownerAddressPreimage = await buildPaylinkCompleteAddress(
    input.paylinkInstance,
    input.paylinkKeys.publicKeys,
  )

  return {
    creationTxHash: input.creationTxHash,
    ownerAddressPreimage,
    masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(input.paylinkKeys.secretKey),
    // The real tagging secret key on the creator/refund path (which carries the
    // tagging secret), zero on the link-only claim path (a recipient holds just
    // the tagging PUBLIC key). The TEE claim/refund spend ignores this field
    // (it authorizes via nhk_m); it is the real key only for the creator-only
    // escape-door path, so it's never fabricated from `secret`.
    masterTaggingSecretKey: input.paylinkKeys.taggingSecret
      ? derivePaylinkTaggingSecretKey(input.paylinkKeys.taggingSecret)
      : GrumpkinScalar.ZERO,
  }
}
