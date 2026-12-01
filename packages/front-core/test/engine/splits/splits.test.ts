import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { createSplits, splitTransition, type SplitRecord } from "../../../src/engine/splits/splits"
import type { Split } from "../../../src/core/split/splitCodec"

const dinner: Split = {
  createdAt: 1_700_000_000_000,
  note: "Dinner",
  token: { address: `0x${"ab".repeat(32)}`, decimals: 6, symbol: "USDC" },
  requester: { tag: "joe" },
  mineAtomic: 20_000_000n,
  shares: [{ payer: { name: "Alex" }, amountAtomic: 20_000_000n, state: "owed" }],
  cancelled: false,
}

describe("splitTransition", () => {
  it("lets only a newer version replace a split", () => {
    const held: SplitRecord = { index: 0, version: 2, ...dinner }
    for (const version of [1, 2])
      expect(splitTransition(held, { type: "found", index: 0, version, ...dinner })).toBeUndefined()
    expect(splitTransition(held, { type: "found", index: 0, version: 3, ...dinner })).toEqual({
      index: 0,
      version: 3,
      ...dinner,
    })
  })
})

describe("createSplits", () => {
  it("keeps each split under its index, with its amounts, across a reopen", async () => {
    const backend = memoryBackend()
    const first = createSplits({ db: openDatabase(backend) })
    await first.ready
    await first.apply({ type: "saved", index: 0, version: 1, operationId: "op", ...dinner })
    await first.apply({ type: "found", index: 3, version: 2, ...dinner, cancelled: true })
    const reopened = createSplits({ db: openDatabase(backend) })
    await reopened.ready
    await new Promise((resolve) => setTimeout(resolve, 0))
    const records = [...reopened.view.get().records].sort((a, b) => a.index - b.index)
    expect(records).toEqual([
      { index: 0, version: 1, operationId: "op", ...dinner },
      { index: 3, version: 2, ...dinner, cancelled: true },
    ])
  })
})
