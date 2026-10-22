import { beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"

const h = vi.hoisted(() => ({
  notesCircuit: { bytecode: "0x" } as { bytecode?: string },
  depositCircuit: { bytecode: "0x" } as { bytecode?: string },
  unprocessedCircuit: { bytecode: "0x" } as { bytecode?: string },
  classify: vi.fn(),
}))
vi.mock("@oxide/refund-proof/frozen_notes_refund/artifact.js", () => ({
  RefundCircuit: h.notesCircuit,
}))
vi.mock("@oxide/refund-proof/frozen_deposit_refund/artifact.js", () => ({
  FrozenDepositRefundCircuit: h.depositCircuit,
}))
vi.mock("@oxide/refund-proof/unprocessed_deposit_refund/artifact.js", () => ({
  UnprocessedDepositRefundCircuit: h.unprocessedCircuit,
}))
vi.mock("@oxide/oxide-client/deposit_refund_eligibility.js", () => ({
  classifyDepositRefund: h.classify,
}))
vi.mock("@oxide/oxide-client/archive_ref.js", () => ({
  resolveFreezeArchive: async () => ({ root: Fr.ONE }),
}))
vi.mock("@oxide/oxide-client/frozen_notes.js", () => ({
  getRefundableFrozenNotes: async () => [],
}))

vi.mock("@oxide/oxide-client/atlatl/refund.js", () => ({
  buildRefundFrozenDepositCalldata: async () => "0xabcd",
  buildRefundFrozenNotesCalldata: async () => "0xabcd",
  buildRefundUnprocessedDepositCalldata: async () => "0xabcd",
}))

const { FrozenRefundMigrationRuntime, readRefundableFrozenDeposits } = await import(
  "../../src/services/FrozenRefundMigrationRuntime.js"
)

const descriptor = (n: number): FrozenDepositDescriptor => ({
  messageKey: new Fr(n).toString(),
  messageLeafIndex: String(n),
  l1BlockNumber: "7",
  sharedSecretSalt: new Fr(100 + n).toString(),
  amount: String(1000 + n),
})

/** An L1 client whose finalized block is `finalized`. */
const l1 = (finalized: bigint) => ({ getBlock: vi.fn(async () => ({ number: finalized })) })

function runtime(over: Record<string, unknown> = {}) {
  const address = EthAddress.random()
  const owner = { address: { equals: () => true } }
  const options = {
    node: { getNodeInfo: vi.fn(), getBlockNumber: vi.fn(async () => 10) },
    pxe: {
      sync: vi.fn(async () => {}),
      getSyncedBlockHeader: vi.fn(async () => ({
        globalVariables: { blockNumber: 10, version: new Fr(1n) },
      })),
    },
    token: { address },
    portal: { address, client: l1(7n), getTxAmountCap: async () => 5_000n },
    rollup: address.toString(),
    rollupVersion: 1n,
    owner,
    depositMetadata: { ownerAddressPreimage: { address: owner.address } },
    depositDescriptors: vi.fn(async () => [descriptor(1)]),
    executor: address,
    tipRecipient: address,
    ...over,
  }
  return { runtime: new FrozenRefundMigrationRuntime(options as never), options }
}

describe("FrozenRefundMigrationRuntime", () => {
  beforeEach(() => {
    h.notesCircuit.bytecode = "0x"
    h.depositCircuit.bytecode = "0x"
    h.unprocessedCircuit.bytecode = "0x"
    h.classify.mockReset()
  })

  it("refuses a stub refund circuit before reading the chain", async () => {
    for (const circuit of [h.notesCircuit, h.depositCircuit, h.unprocessedCircuit]) {
      const { runtime: r, options } = runtime()
      circuit.bytecode = undefined
      await expect(r.validate(EthAddress.random().toString())).rejects.toThrow(
        "A frozen refund circuit is a build stub",
      )
      expect(options.node.getNodeInfo).not.toHaveBeenCalled()
      circuit.bytecode = "0x"
    }
  })

  it("keeps a frozen deposit and an unprocessed one, and drops one claimed before the freeze or refunded", async () => {
    h.classify.mockImplementation(async (_p, _c, deposit: { messageLeafIndex: bigint }) => ({
      kind: ["frozen-deposit", "consumed", "refunded", "unprocessed-deposit"][
        Number(deposit.messageLeafIndex) - 1
      ],
      nullifier: new Fr(deposit.messageLeafIndex + 50n),
    }))
    const found = await readRefundableFrozenDeposits({
      portal: { client: l1(7n) },
      node: {},
      depositMetadata: {},
      descriptors: [1, 2, 3, 4, 1].map(descriptor),
    } as never)
    expect(found.refundable.map(({ kind, id }) => [kind, id])).toEqual([
      ["frozen-deposit", new Fr(51n).toString()],
      ["unprocessed-deposit", new Fr(54n).toString()],
    ])
    expect(found.waiting).toBe(0)
    const { runtime: r } = runtime({ depositDescriptors: async () => [1, 4].map(descriptor) })
    expect(await r.candidates()).toEqual({
      maxNotesPerBatch: expect.any(Number),
      maxBatchAmount: 5_000n,
      waiting: 0n,
      candidates: [
        { id: new Fr(51n).toString(), amount: "1001", kind: "frozen-deposit" },
        { id: new Fr(54n).toString(), amount: "1004", kind: "unprocessed-deposit" },
      ],
    })
  })

  it("leaves a deposit in an L1 block that is not final waiting, unclassified", async () => {
    h.classify.mockResolvedValue({ kind: "unprocessed-deposit", nullifier: Fr.ONE })
    const found = await readRefundableFrozenDeposits({
      portal: { client: l1(6n) },
      node: {},
      depositMetadata: {},
      descriptors: [1, 1].map(descriptor),
    } as never)
    expect(found).toEqual({ refundable: [], waiting: 1, waitingAmount: 1001n })
    expect(h.classify).not.toHaveBeenCalled()
    const { runtime: r } = runtime({
      portal: { address: EthAddress.random(), client: l1(6n), getTxAmountCap: async () => 5_000n },
    })
    expect(await r.candidates()).toMatchObject({ candidates: [], waiting: 1001n })
  })

  it("never reads a failed classification or scan as empty, and does not memoize a failed scan", async () => {
    h.classify.mockRejectedValue(new Error("missing witness"))
    await expect(runtime().runtime.candidates()).rejects.toThrow("missing witness")

    h.classify.mockResolvedValue({ kind: "frozen-deposit", nullifier: Fr.ONE })
    const scan = vi
      .fn()
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValue([descriptor(1)])
    const { runtime: r } = runtime({ depositDescriptors: scan })
    await expect(r.candidates()).rejects.toThrow("rpc down")
    expect((await r.candidates()).candidates).toHaveLength(1)
    await r.candidates()
    expect(scan).toHaveBeenCalledTimes(2)
  })

  it("never reads a failed L1 read as a waiting or refundable deposit", async () => {
    h.classify.mockResolvedValue({ kind: "unprocessed-deposit", nullifier: Fr.ONE })
    const client = { getBlock: async () => Promise.reject(new Error("l1 down")) }
    const { runtime: r } = runtime({
      portal: { address: EthAddress.random(), client, getTxAmountCap: async () => 5_000n },
    })
    await expect(r.candidates()).rejects.toThrow("l1 down")
  })

  it("refuses a fresh scan whose sync resolves behind the source tip", async () => {
    h.classify.mockResolvedValue({ kind: "frozen-deposit", nullifier: Fr.ONE })
    const { runtime: r, options } = runtime()
    options.node.getBlockNumber.mockResolvedValue(11)
    await expect(r.candidates({ fresh: true })).rejects.toThrow("did not sync")
    options.node.getBlockNumber.mockResolvedValue(10)
    expect((await r.candidates({ fresh: true })).candidates).toHaveLength(1)
    expect(options.depositDescriptors).toHaveBeenLastCalledWith({ fresh: true })
  })
})

it("validates a converting executor's funding asset without changing its source asset", async () => {
  const asset = EthAddress.random()
  const dai = EthAddress.random()
  const rollup = EthAddress.random()
  const token = EthAddress.random()
  const options = {
    node: {
      getNodeInfo: async () => ({
        nodeVersion: "6.0.0-nightly.20261014",
        rollupVersion: 1,
        l1ContractAddresses: { rollupAddress: rollup },
      }),
    },
    token: { address: token },
    portal: {
      address: EthAddress.random(),
      getL2Token: async () => token,
      getRollup: async () => rollup,
      getRollupVersion: async () => 1n,
      getUnderlying: async () => asset,
      isFrozen: async () => true,
    },
    rollup: rollup.toString(),
    payoutAsset: dai,
  }
  const converted = runtime(options).runtime
  await expect(converted.validate(dai.toString())).resolves.toBeUndefined()
  await expect(converted.validate(asset.toString())).rejects.toThrow("destination funding asset")
  const plain = runtime({ ...options, payoutAsset: undefined }).runtime
  await expect(plain.validate(asset.toString())).resolves.toBeUndefined()
  await expect(plain.validate(dai.toString())).rejects.toThrow("destination funding asset")
  expect(converted.identity).not.toBe(plain.identity)
})

it("pays the tip in output units and declares DAI while the proof still refunds shares", async () => {
  const dai = EthAddress.random()
  const f = runtime({ payoutAsset: dai, payoutAmount: async (shares: bigint) => shares * 2n })
  const deposit = {
    id: "deposit",
    kind: "frozen-deposit",
    descriptor: { ...descriptor(1), amount: "4" },
  }
  vi.spyOn(
    f.runtime as unknown as { deposits(): Promise<{ refundable: unknown[] }> },
    "deposits",
  ).mockResolvedValue({ refundable: [deposit] })
  const built = await f.runtime.build(
    { kind: "frozen-deposit", ids: ["deposit"] },
    EthAddress.random().toString(),
    5n,
  )
  expect(built.amount).toBe(4n)
  expect(built.operation.payoutToken).toBe(dai)
  expect(built.operation.calldata).toEqual(Buffer.from("abcd", "hex"))
})
