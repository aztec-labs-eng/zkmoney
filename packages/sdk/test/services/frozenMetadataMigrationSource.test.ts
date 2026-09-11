import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import {
  FrozenMetadataMigrationSource,
  type FrozenMigrationRuntime,
} from "../../src/services/FrozenMetadataMigrationSource.js"

function fixture() {
  const recipient = "0x0000000000000000000000000000000000000001" as const
  const saved = new Map<string, MigrationFundingBatch>()
  const runtime: FrozenMigrationRuntime = {
    identity: "isolated-source-toolchain-and-deployment",
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxBatchSize: 2,
      notes: [
        { id: "small", amount: "1" },
        { id: "medium", amount: "8" },
        { id: "large", amount: "20" },
      ],
    })),
    build: vi.fn(async (selection) => ({
      amount: selection.reduce(
        (sum, id) => sum + ({ small: 1n, medium: 8n, large: 20n }[id] ?? 0n),
        0n,
      ),
      operation: { target: recipient, payoutToken: recipient, calldata: "0x1234" as const },
    })),
    refunded: vi.fn(async () => false),
  }
  const options = {
    runtime,
    destinationAsset: recipient,
    destination: { portal: recipient, pool: recipient, factory: recipient, rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO },
    client: { getBlockNumber: async () => 1n, call: vi.fn(async () => ({})) },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
    quoteProcessorTip: async () => 3n,
  } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0]
  const make = () => new FrozenMetadataMigrationSource(options)
  return { runtime, recipient, saved, make, client: options.client }
}

describe("frozen migration batch selection and restart", () => {
  it("selects a sufficient batch within the source limit before proving and rebuilds that selection", async () => {
    const f = fixture()
    const prepared = await f.make().prepare(f.recipient, 15n)
    expect(prepared.netAmount).toBe(17n)
    expect(f.runtime.build).toHaveBeenCalledWith(["large"], f.recipient, 3n)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxBatchSize: 2,
      notes: [
        { id: "new", amount: "100" },
        { id: "large", amount: "20" },
      ],
    })
    await f.make().restore(prepared.id, f.recipient)
    expect(f.runtime.build).toHaveBeenLastCalledWith(["large"], f.recipient, 3n)
    expect(f.saved.get(prepared.id)?.sourceSelection).toEqual(["large"])
  })

  it("rejects insufficient batches before generating a proof", async () => {
    const f = fixture()
    await expect(f.make().prepare(f.recipient, 27n)).rejects.toThrow("No single frozen batch")
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
  })

  it("rejects a proof that the deployed source verifier cannot execute before saving a plan", async () => {
    const f = fixture()
    vi.mocked(f.client.call).mockRejectedValue(new Error("source verifier rejected refund"))
    await expect(f.make().prepare(f.recipient, 15n)).rejects.toThrow("source verifier rejected")
    expect(f.saved.size).toBe(0)
  })

  it("rejects a changed recipient and a batch already refunded on L1", async () => {
    const f = fixture()
    const first = await f.make().prepare(f.recipient, 15n)
    await expect(
      f.make().restore(first.id, "0x0000000000000000000000000000000000000002"),
    ).rejects.toThrow("does not match")
    vi.mocked(f.runtime.refunded).mockResolvedValue(true)
    await expect(f.make().restore(first.id, f.recipient)).rejects.toThrow("already been refunded")
  })

  it("rejects a partially refunded selection even when its proof is cached", async () => {
    const f = fixture()
    const source = f.make()
    const first = await source.prepare(f.recipient, 24n)
    expect(f.runtime.build).toHaveBeenCalledWith(["large", "medium"], f.recipient, 3n)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxBatchSize: 2,
      notes: [{ id: "medium", amount: "8" }],
    })
    await expect(source.restore(first.id, f.recipient)).rejects.toThrow("no longer refundable")
    expect(f.runtime.build).toHaveBeenCalledTimes(1)
  })

  it("does not declare completion while a published remainder lacks a destination receipt", async () => {
    const f = fixture()
    vi.mocked(f.runtime.candidates).mockResolvedValue({ maxBatchSize: 2, notes: [] })
    f.saved.set("remaining-0", {
      binding: f.make().identity,
      recipient: f.recipient,
      amount: "20",
      processorTip: "3",
      fromBlock: "1",
      broadcastTx: "unknown",
      sourceSelection: ["large"],
    })
    expect(await f.make().remainingComplete()).toBe(false)
    f.saved.get("remaining-0")!.received = true
    expect(await f.make().remainingComplete()).toBe(true)
  })
})
