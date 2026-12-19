import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createCardFinalityTestFixture } from "../test/cardFinalityFixture.js"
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
import { cardRollupId } from "./fastWithdrawal.js"
import {
  assertCardFinalityIdentity,
  verifyCardFinality,
  verifyCardFinalityFixture,
  verifyCardTransactionFinality,
  verifyCardHeaderFinality,
  type CardFinalityConfig,
} from "./finality.js"

/** Synthetic RPC responses exercise the installed header, effect, and Merkle implementations. */
async function fixture() {
  const hash = TxHash.fromString(`0x${"11".repeat(32)}`)
  const effect = TxEffect.empty()
  effect.txHash = hash
  const witness = {
    ...(await computeTxEffectMembershipWitness([effect], 0)),
    blockNumber: 1 as never,
  }
  const header = BlockHeader.empty({
    txEffectsTreeRoot: witness.root,
    globalVariables: GlobalVariables.empty({
      chainId: new Fr(1),
      version: new Fr(6),
      blockNumber: 1 as never,
      timestamp: 100n as never,
    }),
  })
  const blockHash = await header.hash()
  const receipt = new MinedTxReceipt(
    hash,
    TxStatus.FINALIZED,
    TxExecutionResult.SUCCESS,
    1n,
    blockHash,
    1 as never,
    1 as never,
    0,
    1 as never,
    undefined,
  )
  const membership = MembershipWitness.empty(30, 1n)
  let root = blockHash.toFr()
  let index = 1n
  for (const sibling of membership.siblingPath) {
    root = await (index & 1n ? computeMerkleHash(sibling, root) : computeMerkleHash(root, sibling))
    index >>= 1n
  }
  const rollupAddress = `0x${"01".repeat(20)}` as const
  const node = {
    getNodeInfo: vi.fn(async () => ({
      l1ChainId: 1,
      rollupVersion: 6,
      realProofs: true,
      l1ContractAddresses: { rollupAddress: EthAddress.fromString(rollupAddress) },
    })),
    getTxReceipt: vi.fn(async () => receipt),
    getTxEffect: vi.fn(async () => ({ data: effect, l2BlockHash: blockHash, l2BlockNumber: 1 })),
    getTxEffectMembershipWitness: vi.fn(async () => witness),
    getBlockData: vi.fn(async () => ({ header, blockHash, checkpointNumber: 2 })),
    getBlockHashMembershipWitnessAtArchive: vi.fn(async () => membership),
  }
  const l1 = {
    getChainId: vi.fn(async () => 1),
    getBlock: vi.fn(async () => ({ number: 50n, hash: `0x${"55".repeat(32)}` })),
    readContract: vi.fn(
      async (request: { functionName: string }): Promise<bigint | `0x${string}`> =>
        request.functionName === "getProvenCheckpointNumber" ? 2n : root.toString(),
    ),
  }
  const config = {
    node,
    l1,
    l1ChainId: 1,
    rollupAddress,
    protocolVersion: new Fr(6),
    domain: {
      version: 1,
      chainId: new Fr(1),
      rollupId: cardRollupId(1n, EthAddress.fromString(rollupAddress), new Fr(6)),
      programIdHash: new Uint8Array(32).fill(2),
      token: AztecAddress.fromNumberUnsafe(3),
      settlementBuffer: AztecAddress.fromNumberUnsafe(4),
    },
  } as unknown as CardFinalityConfig
  return { config, node, l1, hash, effect, header, membership, root, receipt }
}
it("verifies exact effect inclusion with the domain-separated archive at one finalized L1 block", async () => {
  const f = await fixture()
  const verified = await verifyCardFinality(f.config, f.hash.toString())
  expect(verified).toMatchObject({ mode: "finalized_l1_rpc", height: 1n, blockTime: 100n })
  expect(f.l1.getBlock).toHaveBeenCalledWith({ blockTag: "finalized" })
  expect(f.l1.readContract.mock.calls.map(([request]) => request)).toEqual([
    expect.objectContaining({ functionName: "getProvenCheckpointNumber", blockNumber: 50n }),
    expect.objectContaining({ functionName: "archiveAt", args: [2n], blockNumber: 50n }),
  ])
})
it("rejects a node with proof verification off in production and labels fixture-only evidence", async () => {
  const f = await fixture()
  const info = await f.node.getNodeInfo()
  f.node.getNodeInfo.mockResolvedValue({ ...info, realProofs: false })
  await expect(verifyCardFinality(f.config, f.hash.toString())).rejects.toThrow(
    "deployment mismatch",
  )
  expect(f.node.getTxReceipt).not.toHaveBeenCalled()
  expect(await verifyCardFinalityFixture(f.config, f.hash.toString())).toMatchObject({
    mode: "local_fixture",
  })
})
it.each(["chain", "rollup", "version", "program"])(
  "rejects a mismatched configured %s identity",
  async (field) => {
    const f = await fixture()
    if (field === "chain") f.config.l1ChainId = 2
    if (field === "rollup") f.config.rollupAddress = `0x${"02".repeat(20)}`
    if (field === "version") f.config.protocolVersion = new Fr(7)
    if (field === "program") {
      expect(() =>
        assertCardFinalityIdentity(f.config, {
          ...f.config.domain,
          programIdHash: new Uint8Array(32).fill(9),
        }),
      ).toThrow("deployment_mismatch")
      return
    }
    await expect(verifyCardFinality(f.config, f.hash.toString())).rejects.toThrow(
      "deployment_mismatch",
    )
    expect(f.node.getNodeInfo).not.toHaveBeenCalled()
  },
)
it.each(["effect", "header", "sibling", "archive", "receipt"])(
  "rejects altered %s evidence",
  async (field) => {
    const f = await fixture()
    if (field === "effect") f.effect.noteHashes.push(new Fr(7))
    if (field === "header")
      f.node.getBlockData.mockResolvedValue({
        header: BlockHeader.empty(),
        blockHash: await f.header.hash(),
        checkpointNumber: 2,
      })
    if (field === "sibling") f.membership.siblingPath[0] = new Fr(7)
    if (field === "archive")
      f.l1.readContract.mockImplementation(async (request) =>
        request.functionName === "getProvenCheckpointNumber" ? 2n : new Fr(7).toString(),
      )
    if (field === "receipt") (f.receipt as { txHash: TxHash }).txHash = TxHash.zero()
    await expect(verifyCardFinality(f.config, f.hash.toString())).rejects.toThrow()
  },
)
it("does not trust node FINALIZED when the checkpoint is absent from the finalized L1 state", async () => {
  const f = await fixture()
  f.l1.readContract.mockResolvedValueOnce(1n)
  expect(await verifyCardFinality(f.config, f.hash.toString())).toBeNull()
  expect(f.node.getBlockHashMembershipWitnessAtArchive).not.toHaveBeenCalled()
})
it.each(["chain", "rollup", "version"])(
  "rejects a node-reported %s that differs from the pinned identity",
  async (field) => {
    const f = await fixture()
    const info = await f.node.getNodeInfo()
    if (field === "chain") info.l1ChainId = 2
    if (field === "rollup")
      info.l1ContractAddresses.rollupAddress = EthAddress.fromString(`0x${"02".repeat(20)}`)
    if (field === "version") info.rollupVersion = 7
    f.node.getNodeInfo.mockResolvedValue(info)
    await expect(verifyCardFinality(f.config, f.hash.toString())).rejects.toThrow(
      "deployment mismatch",
    )
    expect(f.node.getTxReceipt).not.toHaveBeenCalled()
  },
)

it("authenticates a reverted exact effect without calling it delivery", async () => {
  const f = await fixture()
  const config = await createCardFinalityTestFixture(f.config, f.hash.toString(), "reverted")
  expect(await verifyCardTransactionFinality(config, f.hash.toString())).toMatchObject({
    execution: "reverted",
    txHash: f.hash.toString(),
  })
  expect(await verifyCardFinality(config, f.hash.toString())).toBeNull()
})
it("rejects a receipt execution result that contradicts the exact effect", async () => {
  const f = await fixture()
  f.node.getTxReceipt.mockResolvedValue(
    new MinedTxReceipt(
      f.hash,
      TxStatus.FINALIZED,
      TxExecutionResult.REVERTED,
      1n,
      await f.header.hash(),
      1 as never,
      1 as never,
      0,
      1 as never,
      undefined,
    ),
  )
  await expect(verifyCardTransactionFinality(f.config, f.hash.toString())).rejects.toThrow(
    "canonical transaction effect",
  )
})
it("binds a local PXE header to the finalized archive independently of a receipt", async () => {
  const f = await fixture()
  expect(await verifyCardHeaderFinality(f.config, f.header)).toMatchObject({
    height: 1n,
    blockTime: 100n,
  })
  expect(f.node.getTxReceipt).not.toHaveBeenCalled()
  await expect(verifyCardHeaderFinality(f.config, BlockHeader.empty())).rejects.toThrow()
})
