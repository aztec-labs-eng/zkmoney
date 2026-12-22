import type { Buffer32 } from "@aztec-labs/foundation/buffer"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"

import { extractWithdrawalMessageHashes } from "@oxide/oxide-lib/da_extractors.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { VerifiedWithdrawalInTx } from "@oxide/oxide-client/withdrawal_in_tx.js"
import { OxideTokenContract } from "@obsidion/contracts"

export { computeWithdrawalId }

export interface BurnWithdrawalId {
  messageHash: Fr
  withdrawalId: Buffer32
}

export async function fetchWithdrawalIds(
  node: Pick<AztecNode, "getTxEffect">,
  txHash: TxHash,
  l2Token: AztecAddress,
): Promise<BurnWithdrawalId[]> {
  const effect = await node.getTxEffect(txHash)
  if (!effect) throw new Error(`Tx effect not found for hash ${txHash}`)
  const messageHashes = await extractWithdrawalMessageHashes(effect.data, l2Token)
  return messageHashes.map((messageHash) => ({
    messageHash,
    withdrawalId: computeWithdrawalId(txHash, messageHash),
  }))
}

export async function recoverBurnWithdrawals(args: {
  wallet: Pick<Wallet, "getPrivateEvents">
  node: Pick<AztecNode, "getTxEffect">
  portal: PortalDomain
  owner: AztecAddress
  txHash: TxHash
}): Promise<VerifiedWithdrawalInTx[]> {
  const { withdrawals, failures } = await recoverWithdrawals({
    wallet: args.wallet,
    chain: args.node,
    portal: args.portal,
    owner: args.owner,
    recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
    filter: { txHash: args.txHash },
  })
  if (failures.length > 0) throw new Error(`Burn ${args.txHash}: ${failures[0]!.reason}`)
  return withdrawals
}
