import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { MembershipWitness, SiblingPath } from "@aztec-labs/foundation/trees"
import { BlockHash } from "@aztec-labs/stdlib/block"
import {
  BlockHeader,
  MinedTxReceipt,
  TxEffect,
  TxExecutionResult,
  TxHash,
  TxStatus,
} from "@aztec-labs/stdlib/tx"
import { cardRollupId, type CardWithdrawalDomain } from "./fastWithdrawal.js"
import {
  assertCardFinalityIdentity,
  verifyCardFinality,
  verifyCardFinalityFixture,
  type CardFinalityConfig,
} from "./finality.js"
const { default: captured } = await import("./fixtures/baseline-finality-v6.json", {
  with: { type: "json" },
})

async function replay() {
  const bytes = (value: string) => Buffer.from(value, "base64")
  const header = BlockHeader.fromBuffer(bytes(captured.evidence.header))
  const effect = TxEffect.fromBuffer(bytes(captured.evidence.effect))
  const hash = TxHash.fromString(captured.txHash)
  const blockHash = BlockHash.fromString(captured.receipt.blockHash)
  const membership = MembershipWitness.fromBuffer(bytes(captured.evidence.archiveWitness), 30)
  const raw = bytes(captured.domain)
  const recordedDomain: CardWithdrawalDomain = {
    version: 1,
    chainId: Fr.fromBuffer(raw.subarray(2, 34)),
    rollupId: raw.subarray(34, 66),
    programIdHash: raw.subarray(66, 98),
    token: AztecAddress.fromBuffer(raw.subarray(98, 130)),
    settlementBuffer: AztecAddress.fromBuffer(raw.subarray(130, 162)),
  }
  const receipt = new MinedTxReceipt(
    hash,
    TxStatus.FINALIZED,
    TxExecutionResult.SUCCESS,
    BigInt(captured.receipt.transactionFee),
    blockHash,
    captured.receipt.blockNumber as never,
    captured.receipt.slotNumber as never,
    captured.receipt.txIndexInBlock,
    captured.receipt.epochNumber as never,
    undefined,
  )
  const node = {
    getNodeInfo: async () => ({
      l1ChainId: captured.l1ChainId,
      rollupVersion: captured.rollupVersion,
      realProofs: captured.realProofs,
      l1ContractAddresses: { rollupAddress: EthAddress.fromString(captured.rollupAddress) },
    }),
    getTxReceipt: async () => receipt,
    getTxEffect: async () => ({
      data: effect,
      l2BlockHash: blockHash,
      l2BlockNumber: captured.receipt.blockNumber,
    }),
    getTxEffectMembershipWitness: async () => ({
      blockNumber: captured.receipt.blockNumber,
      root: header.txEffectsTreeRoot,
      categoriesHash: await effect.computeTxEffectCategoriesHash(),
      leafIndex: BigInt(captured.evidence.txWitness.index),
      siblingPath: SiblingPath.fromBuffer(bytes(captured.evidence.txWitness.siblings)),
    }),
    getBlockData: async () => ({
      header,
      blockHash,
      checkpointNumber: captured.blockCheckpointNumber,
    }),
    getBlockHashMembershipWitnessAtArchive: async () => membership,
  }
  const l1 = {
    getChainId: async () => captured.l1ChainId,
    getBlock: async () => ({
      number: BigInt(captured.evidence.l1BlockNumber),
      hash: captured.evidence.l1BlockHash,
    }),
    readContract: vi.fn(
      async (request: { functionName: string }): Promise<bigint | `0x${string}`> =>
        request.functionName === "getProvenCheckpointNumber"
          ? BigInt(captured.evidence.provenCheckpoint)
          : (captured.evidence.archive as `0x${string}`),
    ),
  }
  // This context verifies public inclusion only. The captured Card deployment domain is not accepted.
  const config = {
    node,
    l1,
    l1ChainId: captured.l1ChainId,
    rollupAddress: captured.rollupAddress,
    protocolVersion: new Fr(captured.rollupVersion),
    domain: {
      ...recordedDomain,
      rollupId: cardRollupId(
        BigInt(captured.l1ChainId),
        EthAddress.fromString(captured.rollupAddress),
        new Fr(captured.rollupVersion),
      ),
    },
  } as unknown as CardFinalityConfig
  return { config, recordedDomain, effect, header, membership, l1, receipt }
}
it("verifies captured local public inclusion without accepting its Card domain or production profile", async () => {
  const f = await replay()
  expect(() => assertCardFinalityIdentity({ ...f.config, domain: f.recordedDomain })).toThrow(
    "deployment_mismatch",
  )
  await expect(verifyCardFinality(f.config, captured.txHash)).rejects.toThrow("deployment mismatch")
  expect(await verifyCardFinalityFixture(f.config, captured.txHash)).toMatchObject({
    mode: "local_fixture",
    execution: "success",
    height: 26n,
    blockHash: Buffer.from(captured.receipt.blockHash.slice(2), "hex"),
  })
})
it.each(["txHash", "effect", "header", "sibling", "archive", "chain", "rollup"])(
  "rejects altered captured %s evidence",
  async (field) => {
    const f = await replay()
    let hash = captured.txHash
    if (field === "txHash") hash = TxHash.zero().toString()
    if (field === "effect") f.effect.noteHashes.push(new Fr(7))
    if (field === "header") f.header.globalVariables.timestamp = 1n as never
    if (field === "sibling") f.membership.siblingPath[0] = new Fr(7)
    if (field === "archive")
      f.l1.readContract.mockImplementation(async (request) =>
        request.functionName === "getProvenCheckpointNumber"
          ? BigInt(captured.evidence.provenCheckpoint)
          : new Fr(7).toString(),
      )
    if (field === "chain") f.config.l1ChainId++
    if (field === "rollup") f.config.rollupAddress = `0x${"02".repeat(20)}`
    await expect(verifyCardFinalityFixture(f.config, hash)).rejects.toThrow()
  },
)
