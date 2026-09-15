import type { FieldLike } from "@aztec/aztec.js/abi"
import type { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"
import type { ClaimInput } from "./types.js"

/** Hex proof fields are accepted because browser proof bundles serialize fields. */
export interface PaylinkL1Proof {
  vkey: (FieldLike | string)[]
  proof: (FieldLike | string)[]
  public_inputs: string[]
}

/** Shared ABI construction for registered and account-free escrow exits. */
export async function paylinkL1ClaimArgs(
  paylinkType: string,
  recipient: EthAddress,
  tips: { processorTip: bigint; proverTip: bigint },
  zkProof?: PaylinkL1Proof,
) {
  if (recipient.isZero()) throw new Error("L1 recipient required")
  if (tips.processorTip < 0n || tips.proverTip < 0n) throw new Error("Tips cannot be negative")
  if (paylinkType === DEFAULT_CONTRACTS.paylinkDirect) {
    return [recipient, tips.processorTip, tips.proverTip]
  }
  if (paylinkType !== DEFAULT_CONTRACTS.paylinkEmail) {
    throw new Error(`L1 claim supports direct and email paylinks, got ${paylinkType}`)
  }
  const { zkProof: validated } = await new EmailPaylinkProcessor().prepareClaimInputs({
    zkProof,
  } as ClaimInput)
  const [caller, ...publicInputs] = validated.public_inputs.map((hex) => Fr.fromHexString(hex))
  if (!caller!.equals(recipient.toField())) {
    throw new Error("zkJWT proof is not bound to the withdrawal destination")
  }
  const toField = (field: FieldLike | string) =>
    typeof field === "string" ? Fr.fromHexString(field) : field
  return [
    validated.vkey.map(toField),
    validated.proof.map(toField),
    ...publicInputs,
    recipient,
    tips.processorTip,
    tips.proverTip,
  ]
}
