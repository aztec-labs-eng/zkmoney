import { describe, expect, it } from "vitest"
import { fixed, memoryStore } from "@obsidion/front-core"
import type { SavingsMoveRecord, SavingsSource, WithdrawalRecord } from "@obsidion/front-core"
import type { HoldingFigure } from "@obsidion/front-core/holdings"
import {
  escrowHolding,
  escrowMovesOpen,
} from "../../../src/features/savings/escrow/escrowTasks"

const moveOf = (id: string, extra: Partial<SavingsMoveRecord> = {}) =>
  ({ direction: "out", withdrawalLocalId: id, startTime: 1, ...extra }) as SavingsMoveRecord
const burnOf = (id: string, extra: Partial<WithdrawalRecord> = {}) =>
  ({ localId: id, phase: "done", ...extra }) as WithdrawalRecord

const sourceOf = (moves: SavingsMoveRecord[]) =>
  ({ moves: { load: async () => {}, list: () => moves } }) as unknown as Pick<SavingsSource, "moves">
const burnsOf = (burns: WithdrawalRecord[]) => ({ ready: Promise.resolve(), all: async () => burns })

const claimed = {
  deposit: { inboxIndex: "1", amount: "1", claimed: true },
  vault: { txHash: "0x01" as const, assets: "1", shares: "1" },
}

describe("escrowMovesOpen", () => {
  it("is open while a move owes its claim or a rescan rebuilt a burn the store has not adopted", async () => {
    expect(await escrowMovesOpen(sourceOf([moveOf("a")]), burnsOf([burnOf("a")]))).toBe(true)
    const rebuilt = burnOf("b", { skyMove: {} as WithdrawalRecord["skyMove"] })
    expect(await escrowMovesOpen(sourceOf([]), burnsOf([rebuilt]))).toBe(true)
  })

  it("is closed once every move is claimed with its figures, or its burn failed", async () => {
    const done = sourceOf([moveOf("a", claimed), moveOf("b")])
    expect(await escrowMovesOpen(done, burnsOf([burnOf("a"), burnOf("b", { phase: "failed" })]))).toBe(
      false,
    )
    const failedRebuild = burnOf("c", {
      phase: "failed",
      skyMove: {} as WithdrawalRecord["skyMove"],
    })
    expect(await escrowMovesOpen(sourceOf([]), burnsOf([failedRebuild]))).toBe(false)
  })
})

describe("escrowHolding", () => {
  const figure = { sharePrice: 1n, readAt: 1 } as HoldingFigure
  const source = { featureId: "fea-sky", savings: { l2Token: "0xabc" } } as SavingsSource

  it("names the escrow position with its token and price once the source is built", () => {
    const held = escrowHolding(fixed("escrow", source), memoryStore(figure).readonly)
    expect(held.get()).toEqual([
      expect.objectContaining({ featureId: "fea-sky", l2Token: "0xabc", figure }),
    ])
  })

  it("lists nothing where the deployment has no Sky escrow", () => {
    const none = escrowHolding(fixed<SavingsSource | null>("escrow", null), memoryStore(figure))
    expect(none.get()).toEqual([])
  })
})
