import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const sendMock = vi.fn()
  const batchInstances: Array<{ wallet: unknown; calls: unknown[] }> = []
  return { sendMock, batchInstances }
})

vi.mock("@aztec/aztec.js/contracts", () => {
  class BatchCall {
    wallet: unknown
    calls: unknown[]
    constructor(wallet: unknown, calls: unknown[]) {
      this.wallet = wallet
      this.calls = calls
      h.batchInstances.push(this)
    }
    send(opts: Record<string, unknown>) {
      return h.sendMock(opts)
    }
  }
  return { NO_WAIT: "no-wait", BatchCall }
})
vi.mock("@aztec/aztec.js/addresses", () => ({
  AztecAddress: { fromStringUnsafe: (s: string) => ({ toString: () => s }) },
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: {
    fromString: (s: string) => ({ toString: () => s }),
    ZERO: { toString: () => `0x${"00".repeat(20)}` },
  },
}))
// Tier selection keyed on calldata size: anything over 10k bytes picks the bigger tier. The
// condition is the real one, so the broadcast call carries what the contract expects.
vi.mock("@oxide/oxide-lib/l1_operation_calldata.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@oxide/oxide-lib/l1_operation_calldata.js")>()),
  encodeL1OperationCalldata: (calldata: Buffer) =>
    calldata.length > 10_000
      ? { tier: { method: "broadcast_l1_operation_128k" }, bytesLen: calldata.length, fields: [] }
      : { tier: { method: "broadcast_l1_operation_16k" }, bytesLen: calldata.length, fields: [] },
}))
vi.mock("@obsidion/sdk", () => ({
  ContractService: {
    getInstance: () => ({ registerContractWithName: vi.fn(async () => {}) }),
  },
  DEFAULT_CONTRACTS: { obsidionFPC: "obsidionFPC", sponsorFPC: "sponsorFPC" },
  SIPABroadcasterContract: {
    at: () => ({
      methods: {
        broadcast_l1_operation_16k: (...args: unknown[]) => ({ __interaction: args }),
      },
    }),
  },
}))
vi.mock("@obsidion/front-core", () => ({
  getGenerationSipaBroadcasterArtifact: () => ({}),
}))
vi.mock("@/platform/generationToolchain", () => ({
  isCanonicalToolchainActive: () => true,
  withCanonicalToolchainLease: (fn: () => unknown) => fn(),
}))

import { MAX_EXIT_CALLS_PER_TX } from "@obsidion/core/constants"
import {
  L1OperationCondition,
  L1OperationConditionKind,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import {
  broadcastExitOperations,
  type BroadcastExitOperationDeps,
} from "@/migration/broadcastExitOperation"
import type { MobileV4ExitPayload } from "@/migration/v4StackDeps"

const makeDeps = (): BroadcastExitOperationDeps => ({
  wallet: {
    registerContract: vi.fn(async () => {}),
    getDefaultSendOptions: vi.fn(async () => ({ fee: "sponsor-zk" })),
  },
  node: {
    getContract: vi.fn(async () => ({ instance: true })),
    getTxReceipt: vi.fn(async () => ({ blockNumber: 123 })),
  },
  sender: { toString: () => "0xsender" } as never,
  broadcasterAddress: "0x" + "11".repeat(32),
})

const makePayload = (unitKey: string, batch = 0, byteLen = 32): MobileV4ExitPayload =>
  ({
    unitKey,
    batch,
    target: "0x" + "ab".repeat(20),
    payoutToken: "0x" + "cd".repeat(20),
    // Vary calldata by unitKey so operationIds differ per payload.
    calldata: "0x" + Buffer.from(unitKey.padEnd(byteLen, ".")).toString("hex"),
    nullifiers: [`0x${unitKey}-null`],
  }) as MobileV4ExitPayload

beforeEach(() => {
  h.sendMock.mockReset()
  h.sendMock.mockResolvedValue({ txHash: { toString: () => "0xtxhash" } })
  h.batchInstances.length = 0
})
afterEach(() => vi.useRealTimers())

describe("broadcastExitOperations", () => {
  it("sends 4 payloads as one BatchCall and returns entries sharing the inclusion block", async () => {
    const payloads = ["a", "b", "c", "d"].map((k, i) => makePayload(k, i))
    const out = await broadcastExitOperations(makeDeps(), payloads)

    expect(h.batchInstances).toHaveLength(1)
    expect(h.batchInstances[0].calls).toHaveLength(4)
    expect(h.sendMock).toHaveBeenCalledTimes(1)
    expect(h.sendMock).toHaveBeenCalledWith({ fee: "sponsor-zk", wait: "no-wait" })

    // Each broadcast rides with the condition the refund needs: the broadcast block proven.
    for (const call of h.batchInstances[0].calls as { __interaction: unknown[] }[]) {
      const condition = call.__interaction[4] as L1OperationCondition
      expect(condition).toBeInstanceOf(L1OperationCondition)
      expect(condition.kind).toBe(L1OperationConditionKind.BroadcastBlockProven)
    }

    expect(out).toHaveLength(4)
    expect(out.map((o) => o.unitKey)).toEqual(["a", "b", "c", "d"])
    expect(new Set(out.map((o) => o.operationId)).size).toBe(4)
    expect(out.every((o) => o.broadcastAtL2Block === 123)).toBe(true)
    expect(out[1]).toMatchObject({ unitKey: "b", batch: 1, nullifiers: ["0xb-null"] })
  })

  it("a single payload broadcasts as a one-call batch", async () => {
    const out = await broadcastExitOperations(makeDeps(), [makePayload("solo")])
    expect(h.batchInstances).toHaveLength(1)
    expect(h.batchInstances[0].calls).toHaveLength(1)
    expect(out).toHaveLength(1)
  })

  it("rejects more payloads than the entrypoint has slots for, before sending", async () => {
    const payloads = ["a", "b", "c", "d", "e"].map((k, i) => makePayload(k, i))
    await expect(broadcastExitOperations(makeDeps(), payloads)).rejects.toThrow(
      String(MAX_EXIT_CALLS_PER_TX),
    )
    expect(h.sendMock).not.toHaveBeenCalled()
  })

  it("rejects an empty payload list", async () => {
    await expect(broadcastExitOperations(makeDeps(), [])).rejects.toThrow(/no payloads/)
    expect(h.sendMock).not.toHaveBeenCalled()
  })

  it("rejects when any payload exceeds the 16k tier, before sending", async () => {
    const payloads = [makePayload("ok"), makePayload("big", 1, 12_000)]
    await expect(broadcastExitOperations(makeDeps(), payloads)).rejects.toThrow(
      /broadcast_l1_operation_16k/,
    )
    expect(h.sendMock).not.toHaveBeenCalled()
  })

  it("surfaces an inclusion timeout after the send (retry reconciles by spentness)", async () => {
    vi.useFakeTimers()
    const deps = makeDeps()
    deps.node.getTxReceipt = vi.fn(async () => undefined)

    const pending = broadcastExitOperations(deps, [makePayload("slow")])
    const assertion = expect(pending).rejects.toThrow(/not mined/)
    await vi.advanceTimersByTimeAsync(181_000)
    await assertion
    expect(h.sendMock).toHaveBeenCalledTimes(1)
  })
})
