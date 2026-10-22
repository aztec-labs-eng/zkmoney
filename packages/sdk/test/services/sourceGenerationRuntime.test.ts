import { describe, expect, it, vi } from "vitest"
import type { SourceRefundRuntime } from "@obsidion/core/types"
import { L1OperationConditionKind } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { frozenRuntimeFromSourceGeneration } from "../../src/services/sourceGenerationRuntime.js"

const PORTAL = "0x" + "11".repeat(20)
const DAI = "0x" + "22".repeat(20)

function source(calldata = "0xabcd"): SourceRefundRuntime {
  return {
    identity: "v5-identity",
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 10,
      maxBatchAmount: "2583000000000000000000",
      candidates: [{ id: "0x01", amount: "5", kind: "note" as const }],
    })),
    build: vi.fn(async () => ({
      amount: "5",
      operation: { target: PORTAL, payoutToken: DAI, calldata },
    })),
    refunded: vi.fn(async () => true),
  }
}

describe("frozenRuntimeFromSourceGeneration", () => {
  it("reads amounts back as bigints and passes plain arguments through", async () => {
    const plain = source()
    const runtime = frozenRuntimeFromSourceGeneration(plain)
    expect(runtime.identity).toBe("v5-identity")
    await expect(runtime.candidates({ fresh: true })).resolves.toMatchObject({
      maxBatchAmount: 2583000000000000000000n,
    })
    expect(plain.candidates).toHaveBeenCalledWith({ fresh: true })
    await runtime.validate(DAI as never)
    expect(plain.validate).toHaveBeenCalledWith(DAI)
    await expect(runtime.refunded(["0x01"])).resolves.toBe(true)
  })

  it("reads waiting deposits back as a bigint and keeps each payment link's escrow", async () => {
    const plain = source()
    vi.mocked(plain.candidates).mockResolvedValueOnce({
      maxNotesPerBatch: 10,
      maxBatchAmount: "100",
      waiting: "7",
      candidates: [],
    })
    await expect(frozenRuntimeFromSourceGeneration(plain).candidates()).resolves.toEqual({
      maxNotesPerBatch: 10,
      maxBatchAmount: 100n,
      waiting: 7n,
      candidates: [],
    })
    const link = { id: "0x02", amount: "4", kind: "escrow-note" as const, owner: "0xescrow" }
    vi.mocked(plain.candidates).mockResolvedValueOnce({
      maxNotesPerBatch: 10,
      maxBatchAmount: "100",
      candidates: [link],
    })
    const read = await frozenRuntimeFromSourceGeneration(plain).candidates()
    expect(read.candidates).toEqual([link])
    expect(read).not.toHaveProperty("waiting")
  })

  it("builds an immediate L1 operation from the plain one", async () => {
    const plain = source()
    const built = await frozenRuntimeFromSourceGeneration(plain).build(
      { kind: "note", ids: ["0x01"] },
      PORTAL as never,
      3n,
    )
    expect(plain.build).toHaveBeenCalledWith({ kind: "note", ids: ["0x01"] }, PORTAL, "3")
    expect(built.amount).toBe(5n)
    expect(built.operation.target.toString()).toBe(PORTAL)
    expect(built.operation.payoutToken.toString()).toBe(DAI)
    expect(built.operation.calldata).toEqual(Buffer.from("abcd", "hex"))
    expect(built.operation.condition.kind).toBe(L1OperationConditionKind.Immediate)
  })

  it("refuses calldata that is not hex", async () => {
    await expect(
      frozenRuntimeFromSourceGeneration(source("abcd")).build(
        { kind: "note", ids: ["0x01"] },
        PORTAL as never,
        3n,
      ),
    ).rejects.toThrow(/malformed calldata/)
  })
})

it("does not open another source approval after the upgrade queue is prepared", async () => {
  const plain = source()
  const runtime = frozenRuntimeFromSourceGeneration(plain, () => {
    throw new Error("approval required")
  })
  await expect(runtime.build({ kind: "note", ids: ["0x01"] }, PORTAL as never, 3n)).rejects.toThrow(
    "approval required",
  )
  expect(plain.build).not.toHaveBeenCalled()
})
