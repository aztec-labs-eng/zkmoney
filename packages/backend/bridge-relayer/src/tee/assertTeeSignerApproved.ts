import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { deriveStorageSlotInMap } from "@aztec/stdlib/hash"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import { APPROVED_SIGNERS_STORAGE_SLOT, splitSecpCoord } from "@oxide/oxide-lib/types.js"

import type { ITEESigner } from "./ITEESigner.js"

export interface TeeSignerApprovalStatus {
  signerEthAddress: string
  signerKey: Fr
  innerStorageSlot: Fr
  value: Fr
  isApproved: boolean
}

export async function getTeeSignerApprovalStatus(params: {
  node: AztecNode
  l2BridgeAddress: AztecAddress
  signer: Pick<ITEESigner, "ethAddress" | "publicKey">
}): Promise<TeeSignerApprovalStatus> {
  const x = splitSecpCoord(params.signer.publicKey.x)
  const y = splitSecpCoord(params.signer.publicKey.y)
  const signerKey = await poseidon2Hash([x.hi, x.lo, y.hi, y.lo])
  const innerStorageSlot = await deriveStorageSlotInMap(APPROVED_SIGNERS_STORAGE_SLOT, signerKey)
  const value = await params.node.getPublicStorageAt(
    "latest",
    params.l2BridgeAddress,
    innerStorageSlot,
  )

  return {
    signerEthAddress: params.signer.ethAddress.toString(),
    signerKey,
    innerStorageSlot,
    value,
    isApproved: value.equals(Fr.ONE),
  }
}

export async function assertTeeSignerApproved(params: {
  node: AztecNode
  l2BridgeAddress: AztecAddress
  signer: Pick<ITEESigner, "ethAddress" | "publicKey">
  logger?: Logger
}): Promise<TeeSignerApprovalStatus> {
  const logger = params.logger ?? createLogger("assertTeeSignerApproved")
  const status = await getTeeSignerApprovalStatus(params)

  if (!status.isApproved) {
    throw new Error(
      "TEE signer is not approved on the L2 assertedToken bridge; refusing to process " +
        "sandbox claims because balances would stay 0 after sweep/claim. " +
        `signer=${status.signerEthAddress}, bridge=${params.l2BridgeAddress.toString()}, ` +
        `approved_signers_slot=${status.innerStorageSlot.toString()}, ` +
        `value=${status.value.toString()}. ` +
        "Run the sandbox deploy with --deployL1 --deployTokens --force using the same " +
        "TEE_SECP_SK, then restart the sandbox servers.",
    )
  }

  logger.info(
    `TEE signer approved on L2 assertedToken: signer=${status.signerEthAddress}, ` +
      `slot=${status.innerStorageSlot.toString()}`,
  )
  return status
}
