// @vitest-environment node
// An upgraded device's retired Savings rows show the figures the base build showed for the same store.
import type { HoldingPrice } from "../../../src/core/services/holdings/holdingFigures"
import { createMoveStore } from "../../../src/engine/moves/moves"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import type { Address } from "viem"
import { describe, expect, it, vi } from "vitest"
import base from "../../fixtures/savingsStore.base.json"
import { savingsMoveFigure } from "../../../src/engine/moves/savingsMove"

const SKY = { id: "fea-sky-v6", factory: base.addresses.factory as Address }
/** The moves the base build's historic import carried from a retired rollup. */
const RETIRED = new Set(["case-retired-open", "case-retired-claimed"])

describe("an upgraded device's retired Savings rows", () => {
  it("show each retired move's figure on both sides as the base build did", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const db = openDatabase(memoryBackend(new Map(Object.entries(base.databases.current))))
    const withdrawals = createWithdrawals({ db, now: () => base.now })
    const moves = createMoveStore(db, {
      withdrawals: withdrawals.ready,
      sky: async () => SKY,
    })
    const records = await loadRecords(moves.view)
    const price = {
      sharePrice: BigInt(base.base.sharePrice),
      shareDecimals: 18,
      assetDecimals: 18,
    } as HoldingPrice
    const shown = Object.fromEntries(
      records.map((move) => [
        move.id,
        {
          savings: savingsMoveFigure(move, "savings", price)?.toString(),
          main: savingsMoveFigure(move, "main", price)?.toString(),
        },
      ]),
    )
    const was = Object.fromEntries(
      Object.entries(base.base.rows).flatMap(([id, row]) =>
        RETIRED.has(id) ? [[id, row.figure]] : [],
      ),
    )
    expect(shown).toEqual(was)
  })
})
