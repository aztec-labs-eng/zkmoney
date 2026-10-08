import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { WITHDRAW_RELAYER_TIP as TIP } from "@obsidion/core/constants"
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
        { id: "small", amount: String(TIP) },
        { id: "medium", amount: String(8n * TIP) },
        { id: "large", amount: String(20n * TIP) },
      ],
    })),
    build: vi.fn(async (selection) => ({
      amount: selection.reduce(
        (sum, id) => sum + ({ small: TIP, medium: 8n * TIP, large: 20n * TIP }[id] ?? 0n),
        0n,
      ),
      operation: { target: recipient, payoutToken: recipient, calldata: "0x1234" as const },
    })),
    refunded: vi.fn(async () => false),
  }
  const options = {
    runtime,
    destinationAsset: recipient,
    destination: { portal: recipient, factory: recipient, rollupVersion: 5n },
    registered: { user: AztecAddress.ZERO },
    client: { getBlockNumber: async () => 1n, call: vi.fn(async () => ({})) },
    batches: {
      get: async (id: string) => saved.get(id),
      set: async (id: string, batch: MigrationFundingBatch) => {
        saved.set(id, structuredClone(batch))
      },
    },
  } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0]
  const make = () => new FrozenMetadataMigrationSource(options)
  return { runtime, recipient, saved, make, client: options.client }
}

describe("frozen migration batch selection and restart", () => {
  it("selects a sufficient batch within the source limit before proving and rebuilds that selection", async () => {
    const f = fixture()
    const prepared = await f.make().prepare(f.recipient, 15n * TIP)
    expect(prepared.netAmount).toBe(19n * TIP)
    expect(f.runtime.build).toHaveBeenCalledWith(["large"], f.recipient, TIP)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxBatchSize: 2,
      notes: [
        { id: "new", amount: String(100n * TIP) },
        { id: "large", amount: String(20n * TIP) },
      ],
    })
    await f.make().restore(prepared.id, f.recipient)
    expect(f.runtime.build).toHaveBeenLastCalledWith(["large"], f.recipient, TIP)
    expect(f.saved.get(prepared.id)?.sourceSelection).toEqual(["large"])
  })

  it("rejects insufficient batches before generating a proof", async () => {
    const f = fixture()
    await expect(f.make().prepare(f.recipient, 28n * TIP)).rejects.toThrow("No single frozen batch")
    expect(f.runtime.build).not.toHaveBeenCalled()
    expect(f.saved.size).toBe(0)
  })

  it("rejects a proof that the deployed source verifier cannot execute before saving a plan", async () => {
    const f = fixture()
    vi.mocked(f.client.call).mockRejectedValue(new Error("source verifier rejected refund"))
    await expect(f.make().prepare(f.recipient, 15n * TIP)).rejects.toThrow(
      "source verifier rejected",
    )
    expect(f.saved.size).toBe(0)
  })

  it("rejects a changed recipient and a batch already refunded on L1", async () => {
    const f = fixture()
    const first = await f.make().prepare(f.recipient, 15n * TIP)
    await expect(
      f.make().restore(first.id, "0x0000000000000000000000000000000000000002"),
    ).rejects.toThrow("does not match")
    vi.mocked(f.runtime.refunded).mockResolvedValue(true)
    await expect(f.make().restore(first.id, f.recipient)).rejects.toThrow("already been refunded")
  })

  it("rejects a partially refunded selection even when its proof is cached", async () => {
    const f = fixture()
    const source = f.make()
    const first = await source.prepare(f.recipient, 24n * TIP)
    expect(f.runtime.build).toHaveBeenCalledWith(["large", "medium"], f.recipient, TIP)
    vi.mocked(f.runtime.candidates).mockResolvedValue({
      maxBatchSize: 2,
      notes: [{ id: "medium", amount: String(8n * TIP) }],
    })
    await expect(source.restore(first.id, f.recipient)).rejects.toThrow("no longer refundable")
    expect(f.runtime.build).toHaveBeenCalledTimes(1)
  })

  it("reuses the proof for a selection stored under another batch id", async () => {
    const f = fixture()
    const source = f.make()
    const first = await source.prepare(f.recipient, 15n * TIP)
    f.saved.set("remaining-0", f.saved.get(first.id)!)
    await source.restore("remaining-0", f.recipient)
    await source.restore(first.id, f.recipient)
    expect(f.runtime.build).toHaveBeenCalledTimes(1)
  })

  it("does not declare completion while a published remainder lacks a destination receipt", async () => {
    const f = fixture()
    vi.mocked(f.runtime.candidates).mockResolvedValue({ maxBatchSize: 2, notes: [] })
    f.saved.set("remaining-0", {
      binding: f.make().identity,
      recipient: f.recipient,
      amount: String(20n * TIP),
      exitFee: String(TIP),
      fromBlock: "1",
      broadcastTx: "unknown",
      sourceSelection: ["large"],
    })
    expect(await f.make().remainingComplete()).toBe(false)
    f.saved.get("remaining-0")!.received = true
    expect(await f.make().remainingComplete()).toBe(true)
  })
})
