import { TxHash } from "@aztec-labs/stdlib/tx"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import { buildPaylinkCompleteAddress, type PaylinkKeyMaterial } from "../escrow/paylinkKeys.js"
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

export function makePaylinkSpendMetadataResolver(
  paylinkInstance: ContractInstanceWithAddress,
  depositTxHash: TxHash | undefined,
  paylinkKeys: PaylinkKeyMaterial,
): SpendMetadataResolver {
  return async (nullified) => {
    if (!nullified.owner.equals(paylinkInstance.address)) {
      throw new Error(
        `[paylinkSpendMetadataResolver] Unexpected nullification owner ${nullified.owner.toString()}; only paylink contract ${paylinkInstance.address.toString()} is supported. ` +
          `If a paylink flow now spends notes from another owner, compose this resolver with one for that owner.`,
      )
    }
    const creationTxHash = depositTxHash ?? nullified.creationTxHash
    if (creationTxHash.equals(TxHash.zero())) {
      throw new Error(
        "[paylinkSpendMetadataResolver] escrow note has no creation tx: the deposit is not found on chain and the note is not settled",
      )
    }
    return buildPaylinkSpendMetadata({ paylinkInstance, creationTxHash, paylinkKeys })
  }
}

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
  }
}
