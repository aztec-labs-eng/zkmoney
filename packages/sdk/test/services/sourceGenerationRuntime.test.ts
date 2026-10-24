import { describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { SourceRefundRuntime } from "@obsidion/core/types"
import { L1OperationConditionKind } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { frozenRuntimeFromSourceGeneration } from "../../src/services/sourceGenerationRuntime.js"

const PORTAL = "0x" + "11".repeat(20)
const DAI = "0x" + "22".repeat(20)
const EXECUTOR = "0x" + "33".repeat(20)
const executorCall = {
  executor: EthAddress.fromString(EXECUTOR),
  userPayload: Buffer.from("c0".repeat(64), "hex"),
  relayerPayload: Buffer.alloc(20),
}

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

  it("hands the bundle the executor call as hex, unchanged", async () => {
    const plain = source()
    await frozenRuntimeFromSourceGeneration(plain).build(
      { kind: "note", ids: ["0x01"] },
      executorCall,
    )
    expect(plain.build).toHaveBeenCalledWith(
      { kind: "note", ids: ["0x01"] },
      {
        executor: EXECUTOR,
        userPayload: `0x${"c0".repeat(64)}`,
        relayerPayload: `0x${"00".repeat(20)}`,
      },
    )
  })

  it("builds an immediate L1 operation from the plain one", async () => {
    const plain = source()
    const built = await frozenRuntimeFromSourceGeneration(plain).build(
      { kind: "note", ids: ["0x01"] },
      executorCall,
    )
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
        executorCall,
      ),
    ).rejects.toThrow(/malformed calldata/)
  })
})
