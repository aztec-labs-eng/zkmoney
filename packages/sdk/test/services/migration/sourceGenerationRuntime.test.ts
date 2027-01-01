import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { SourceExecutorCall, SourceRefundRuntime } from "@obsidion/core/types"
import { decodeMigrationPayload } from "@obsidion/l1-contracts/migration_executor.js"
import { frozenRuntimeFromSourceGeneration } from "../../../src/services/migration/sourceGenerationRuntime.js"

const addr = (byte: string) => `0x${byte.repeat(20)}` as `0x${string}`
const PORTAL = addr("11")
const DAI = addr("22")
const RECIPIENT = addr("33")
const DEST = addr("de")
const EXECUTOR = addr("e1")
const COMMITMENT = new Fr(1234n).toString() as `0x${string}`

const PLAIN_CALL: SourceExecutorCall = {
  executor: addr("9a"),
  userPayload: `0x${"01".repeat(64)}`,
  relayerPayload: `0x${"02".repeat(64)}`,
}

function source(calldata = "0xabcd", amount = "500"): SourceRefundRuntime {
  return {
    identity: "v5-identity",
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 10,
      maxBatchAmount: "2583000000000000000000",
      candidates: [{ id: "0x01", amount, kind: "note" as const }],
    })),
    plainExecutorCall: vi.fn(async () => PLAIN_CALL),
    build: vi.fn(async () => ({
      amount,
      operation: { target: PORTAL, payoutToken: DAI, calldata },
    })),
    refunded: vi.fn(async () => true),
  }
}

const route = { executor: EXECUTOR, sourcePortal: PORTAL, destinationPortal: DEST }

const note = { kind: "note" as const, ids: ["0x01"] }

describe("frozenRuntimeFromSourceGeneration", () => {
  it("reads amounts back as bigints and passes plain arguments through", async () => {
    const plain = source()
    const runtime = frozenRuntimeFromSourceGeneration(plain)
    expect(runtime.identity).toBe("v5-identity")
    expect(runtime.migration).toBeUndefined()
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

  it.each([
    ["with no route", undefined],
    ["with a route present", route],
  ])(
    "refunds an address through the generation's plain executor call, with no tip, %s",
    async (_, served) => {
      const plain = source()
      const runtime = frozenRuntimeFromSourceGeneration(plain, undefined, served)
      const built = await runtime.build(note, RECIPIENT)
      expect(plain.plainExecutorCall).toHaveBeenCalledWith(RECIPIENT, "0")
      expect(plain.build).toHaveBeenCalledWith(note, PLAIN_CALL)
      expect(built).toEqual({ amount: 500n, call: { to: PORTAL, data: "0xabcd" } })
    },
  )

  it("refuses a commitment without a migration route", async () => {
    const plain = source()
    await expect(
      frozenRuntimeFromSourceGeneration(plain).build(note, { recipientCommitment: COMMITMENT }),
    ).rejects.toThrow(/No migration route serves this source/)
    expect(plain.build).not.toHaveBeenCalled()
  })

  it("refuses a refund that moves nothing", async () => {
    await expect(
      frozenRuntimeFromSourceGeneration(source("0xabcd", "0")).build(note, RECIPIENT),
    ).rejects.toThrow(/moves nothing/)
  })

  it("refuses calldata or an executor call that is not hex", async () => {
    await expect(
      frozenRuntimeFromSourceGeneration(source("abcd")).build(note, RECIPIENT),
    ).rejects.toThrow(/malformed refund call/)
    const plain = source()
    vi.mocked(plain.plainExecutorCall).mockResolvedValueOnce({ ...PLAIN_CALL, userPayload: "01" })
    await expect(frozenRuntimeFromSourceGeneration(plain).build(note, RECIPIENT)).rejects.toThrow(
      /malformed executor call/,
    )
    expect(plain.build).not.toHaveBeenCalled()
  })

  it("does not open another source approval after the upgrade queue is prepared", async () => {
    const plain = source()
    const runtime = frozenRuntimeFromSourceGeneration(plain, () => {
      throw new Error("approval required")
    })
    await expect(runtime.build(note, RECIPIENT)).rejects.toThrow("approval required")
    expect(plain.build).not.toHaveBeenCalled()
  })
})

describe("frozenRuntimeFromSourceGeneration on a migration route", () => {
  it("refunds a commitment through the route's MigrationExecutor, with no tip", async () => {
    const plain = source()
    const runtime = frozenRuntimeFromSourceGeneration(plain, undefined, route)
    const built = await runtime.build(note, { recipientCommitment: COMMITMENT })

    const [, executorCall] = vi.mocked(plain.build).mock.calls[0]!
    expect(executorCall.executor).toBe(EXECUTOR)
    const payload = decodeMigrationPayload(Buffer.from(executorCall.userPayload.slice(2), "hex"))
    expect(payload.recipientCommitment.toString()).toBe(COMMITMENT)
    expect(payload.relayerTip).toBe(0n)
    expect(plain.plainExecutorCall).not.toHaveBeenCalled()
    expect(built).toEqual({ amount: 500n, call: { to: PORTAL, data: "0xabcd" } })
  })

  it("refuses a commitment's refund that calls another contract than the old portal", async () => {
    const plain = source()
    const elsewhere = { ...route, sourcePortal: addr("77") }
    await expect(
      frozenRuntimeFromSourceGeneration(plain, undefined, elsewhere).build(note, {
        recipientCommitment: COMMITMENT,
      }),
    ).rejects.toThrow(/does not call the route's source portal/)
  })
})
