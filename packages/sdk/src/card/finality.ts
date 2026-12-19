import { RollupAbi } from "@aztec-foundation/l1-artifacts"
import { computeMerkleHash } from "@aztec-labs/stdlib/hash"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { cardRollupId, type CardWithdrawalDomain } from "./fastWithdrawal.js"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxHash, type BlockHeader, verifyTxEffectMembershipWitness } from "@aztec-labs/stdlib/tx"
import type { Address, PublicClient } from "viem"

export interface CardFinalityConfig {
  node: AztecNode
  l1: PublicClient
  l1ChainId: number
  rollupAddress: Address
  protocolVersion: Fr
  domain: CardWithdrawalDomain
}

/** Rejects a node-independent identity that differs from the immutable program domain. */
export function assertCardFinalityIdentity(config: CardFinalityConfig, domain = config.domain) {
  const expected = cardRollupId(
    BigInt(config.l1ChainId),
    EthAddress.fromString(config.rollupAddress),
    config.protocolVersion,
  )
  if (
    !Number.isSafeInteger(config.l1ChainId) ||
    config.l1ChainId <= 0 ||
    domain.version !== 1 ||
    !domain.chainId.equals(new Fr(config.l1ChainId)) ||
    !Buffer.from(expected).equals(Buffer.from(domain.rollupId)) ||
    !domain.chainId.equals(config.domain.chainId) ||
    !Buffer.from(domain.rollupId).equals(Buffer.from(config.domain.rollupId)) ||
    !Buffer.from(domain.programIdHash).equals(Buffer.from(config.domain.programIdHash)) ||
    !domain.token.equals(config.domain.token) ||
    !domain.settlementBuffer.equals(config.domain.settlementBuffer)
  )
    throw new Error("card_finality_deployment_mismatch")
}

/** Production delivery requires real proofs and the archive at the L1 finalized block. */
export async function verifyCardFinality(config: CardFinalityConfig, hash: string) {
  const result = await verifyCardTransactionFinality(config, hash)
  return result?.execution === "success" ? result : null
}

/** An execution result is authoritative only with exact finalized effect inclusion. */
export function verifyCardTransactionFinality(config: CardFinalityConfig, hash: string) {
  return verify(config, hash, "finalized_l1_rpc")
}

/** Binds a trusted local PXE header to the configured Rollup's finalized archive. */
export async function verifyCardHeaderFinality(config: CardFinalityConfig, header: BlockHeader) {
  await assertNodeIdentity(config, "finalized_l1_rpc")
  const hash = await header.hash()
  const block = await config.node.getBlockData(hash)
  if (!block) return null
  if (!block.blockHash.equals(hash)) throw new Error("Invalid canonical block header")
  const result = await finalizedBlock(config, block, "finalized_l1_rpc")
  return result ? { ...result, evidence: Buffer.from(JSON.stringify(result.evidence)) } : null
}

/** Test entry only. This evidence cannot establish production delivery. */
export function verifyCardFinalityFixture(config: CardFinalityConfig, hash: string) {
  return verify(config, hash, "local_fixture")
}

type FinalityMode = "finalized_l1_rpc" | "local_fixture"
type BlockData = NonNullable<Awaited<ReturnType<AztecNode["getBlockData"]>>>

async function assertNodeIdentity(config: CardFinalityConfig, mode: FinalityMode) {
  assertCardFinalityIdentity(config)
  const { node, l1, rollupAddress } = config
  const info = await node.getNodeInfo()
  if (
    info.l1ChainId !== config.l1ChainId ||
    (await l1.getChainId()) !== config.l1ChainId ||
    info.l1ContractAddresses.rollupAddress.toString().toLowerCase() !==
      rollupAddress.toLowerCase() ||
    (mode !== "local_fixture" && !info.realProofs) ||
    !config.protocolVersion.equals(new Fr(info.rollupVersion))
  )
    throw new Error("Aztec finality deployment mismatch")
}

async function verify(config: CardFinalityConfig, hash: string, mode: FinalityMode) {
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error("card_finality_invalid_hash")
  await assertNodeIdentity(config, mode)
  const { node } = config
  const txHash = TxHash.fromString(hash)
  const receipt = await node.getTxReceipt(txHash)
  if (!receipt.txHash.equals(txHash)) throw new Error("card_finality_invalid_receipt")
  if (!receipt.isMined()) return null
  const successful = receipt.hasExecutionSucceeded()
  if (successful === receipt.hasExecutionReverted())
    throw new Error("Invalid transaction execution result")
  const [effect, witness, block] = await Promise.all([
    node.getTxEffect(txHash),
    node.getTxEffectMembershipWitness(txHash),
    node.getBlockData(receipt.blockHash),
  ])
  if (!effect || !witness || !block) return null
  if (
    !effect.data.txHash.equals(txHash) ||
    !effect.l2BlockHash.equals(receipt.blockHash) ||
    effect.l2BlockNumber !== receipt.blockNumber ||
    witness.blockNumber !== receipt.blockNumber ||
    !block.blockHash.equals(receipt.blockHash) ||
    !block.header.globalVariables.chainId.equals(config.domain.chainId) ||
    !block.header.globalVariables.version.equals(config.protocolVersion) ||
    !(await block.header.hash()).equals(receipt.blockHash) ||
    block.header.getBlockNumber() !== receipt.blockNumber ||
    effect.data.revertCode.isOK() !== successful ||
    !(await verifyTxEffectMembershipWitness(
      await effect.data.computeTxEffectsTreeLeaf(),
      witness,
      block.header.txEffectsTreeRoot,
    ))
  )
    throw new Error("Invalid canonical transaction effect")
  const finalized = await finalizedBlock(config, block, mode)
  if (!finalized) return null
  return {
    ...finalized,
    execution: successful ? ("success" as const) : ("reverted" as const),
    txHash: txHash.toString(),
    effectDigest: (await effect.data.computeTxEffectCategoriesHash()).toBuffer(),
    evidence: Buffer.from(
      JSON.stringify({
        ...finalized.evidence,
        effect: effect.data.toBuffer().toString("base64"),
        txWitness: {
          index: witness.leafIndex.toString(),
          siblings: witness.siblingPath.toBuffer().toString("base64"),
        },
      }),
    ),
  }
}

async function finalizedBlock(config: CardFinalityConfig, block: BlockData, mode: FinalityMode) {
  const { node, l1, rollupAddress } = config
  if (
    !(await block.header.hash()).equals(block.blockHash) ||
    !block.header.globalVariables.chainId.equals(config.domain.chainId) ||
    !block.header.globalVariables.version.equals(config.protocolVersion)
  )
    throw new Error("Invalid canonical block header")
  const finalized = await l1.getBlock({ blockTag: "finalized" })
  const proven = await l1.readContract({
    address: rollupAddress,
    abi: RollupAbi,
    functionName: "getProvenCheckpointNumber",
    blockNumber: finalized.number,
  })
  if (BigInt(block.checkpointNumber) > proven) return null
  const archiveHex = await l1.readContract({
    address: rollupAddress,
    abi: RollupAbi,
    functionName: "archiveAt",
    args: [proven],
    blockNumber: finalized.number,
  })
  const archive = Fr.fromString(archiveHex)
  const membership = await node.getBlockHashMembershipWitnessAtArchive({ archive }, block.blockHash)
  if (!membership) return null
  if (
    membership.leafIndex !== BigInt(block.header.getBlockNumber()) ||
    membership.siblingPath.length !== 30 ||
    membership.leafIndex < 0n ||
    membership.leafIndex >= 1n << 30n
  )
    throw new Error("Invalid finalized archive witness")
  let root: Fr = block.blockHash.toFr()
  let index = membership.leafIndex
  for (const sibling of membership.siblingPath) {
    root = await (index & 1n ? computeMerkleHash(sibling, root) : computeMerkleHash(root, sibling))
    index >>= 1n
  }
  if (!root.equals(archive)) throw new Error("Finalized archive root mismatch")
  return {
    mode,
    blockHash: block.blockHash.toBuffer(),
    height: BigInt(block.header.getBlockNumber()),
    blockTime: BigInt(block.header.globalVariables.timestamp),
    evidence: {
      version: 1,
      mode,
      l1ChainId: config.l1ChainId,
      rollupAddress,
      l1BlockHash: finalized.hash,
      l1BlockNumber: finalized.number.toString(),
      provenCheckpoint: proven.toString(),
      archive: archiveHex,
      header: block.header.toBuffer().toString("base64"),
      archiveWitness: membership.toBuffer().toString("base64"),
    },
  }
}
