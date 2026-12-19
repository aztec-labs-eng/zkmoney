import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { RevertCode } from "@aztec-labs/stdlib/avm"
import { MembershipWitness } from "@aztec-labs/foundation/trees"
import { computeMerkleHash } from "@aztec-labs/stdlib/hash"
import {
  BlockHeader,
  GlobalVariables,
  MinedTxReceipt,
  TxEffect,
  TxExecutionResult,
  TxHash,
  TxStatus,
  computeTxEffectMembershipWitness,
} from "@aztec-labs/stdlib/tx"
import type { CardFinalityConfig } from "../card/finality.js"

/** Synthetic RPC responses with actual tree hashes. These are not evidence from a deployed Rollup. */
export async function createCardFinalityTestFixture(
  identity: Pick<CardFinalityConfig, "domain" | "protocolVersion" | "rollupAddress" | "l1ChainId">,
  hash: string,
  execution: "success" | "reverted" = "success",
  blockTime = 100n,
): Promise<CardFinalityConfig> {
  const txHash = TxHash.fromString(hash)
  const effect = TxEffect.empty()
  effect.txHash = txHash
  effect.revertCode = execution === "success" ? RevertCode.OK : RevertCode.REVERTED
  const witness = {
    ...(await computeTxEffectMembershipWitness([effect], 0)),
    blockNumber: 1 as never,
  }
  const header = BlockHeader.empty({
    txEffectsTreeRoot: witness.root,
    globalVariables: GlobalVariables.empty({
      chainId: identity.domain.chainId,
      version: identity.protocolVersion,
      blockNumber: 1 as never,
      timestamp: blockTime as never,
    }),
  })
  const blockHash = await header.hash()
  const receipt = new MinedTxReceipt(
    txHash,
    TxStatus.FINALIZED,
    execution === "success" ? TxExecutionResult.SUCCESS : TxExecutionResult.REVERTED,
    1n,
    blockHash,
    1 as never,
    1 as never,
    0,
    1 as never,
    undefined,
  )
  const membership = MembershipWitness.empty(30, 1n)
  let archive = blockHash.toFr()
  let index = 1n
  for (const sibling of membership.siblingPath) {
    archive = await (index & 1n
      ? computeMerkleHash(sibling, archive)
      : computeMerkleHash(archive, sibling))
    index >>= 1n
  }
  return {
    ...identity,
    node: {
      getNodeInfo: async () => ({
        l1ChainId: identity.l1ChainId,
        rollupVersion: identity.protocolVersion.toNumber(),
        realProofs: true,
        l1ContractAddresses: { rollupAddress: EthAddress.fromString(identity.rollupAddress) },
      }),
      getTxReceipt: async () => receipt,
      getTxEffect: async () => ({ data: effect, l2BlockHash: blockHash, l2BlockNumber: 1 }),
      getTxEffectMembershipWitness: async () => witness,
      getBlockData: async () => ({ header, blockHash, checkpointNumber: 2 }),
      getBlockHashMembershipWitnessAtArchive: async () => membership,
    } as unknown as CardFinalityConfig["node"],
    l1: {
      getChainId: async () => identity.l1ChainId,
      getBlock: async () => ({ number: 50n, hash: `0x${"55".repeat(32)}` }),
      readContract: async (request: { functionName: string }) =>
        request.functionName === "getProvenCheckpointNumber" ? 2n : archive.toString(),
    } as unknown as CardFinalityConfig["l1"],
  }
}
