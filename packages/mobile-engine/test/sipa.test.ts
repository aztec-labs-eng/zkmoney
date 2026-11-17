import { memoryStore, type RecordSet, type SipaDeposit } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { depositReplay } from "../src/app/sipa"

const swept = (inboxIndex: string, more: { spent?: true } = {}) =>
  ({ inboxIndex, amount: "1", ...more } as NonNullable<SipaDeposit["pendingSweeps"]>[number])

const record = (over: Partial<SipaDeposit>) => ({ sipaAddress: "0x1", ...over } as SipaDeposit)

function replaying(records: readonly SipaDeposit[] = [], loaded = true) {
  const marked: string[] = []
  const reads: number[] = []
  let now = 100
  const view = memoryStore<RecordSet<SipaDeposit>>({ records, loaded, failed: false })
  const replay = depositReplay({
    milestones: { mark: (m) => void marked.push(m), progress() {} },
    refreshBalance: async () => void reads.push(now),
    records: view,
    now: () => now,
  })
  return { replay, view, marked, reads, at: (ms: number) => (now = ms) }
}

describe("depositReplay", () => {
  it("calls the deposits stored from a clean claim run until a run stores one or starts failing", async () => {
    const { replay, marked, reads, at } = replaying()
    expect(replay.replay.get()).toEqual({ stored: false })
    replay.milestones.mark("depositsReplayed")
    expect(replay.replay.get()).toEqual({ stored: true })
    at(200)
    await replay.refreshBalance()
    expect(reads).toEqual([200])
    expect(replay.replay.get()).toEqual({ stored: false, storedAt: 200 })
    replay.milestones.mark("depositsReplayed")
    expect(replay.replay.get()).toEqual({ stored: true, storedAt: 200 })
    replay.syncFailed()
    expect(replay.replay.get()).toEqual({ stored: false, storedAt: 200 })
    replay.milestones.mark("firstBalance")
    expect(replay.replay.get()).toEqual({ stored: false, storedAt: 200 })
    expect(marked).toEqual(["depositsReplayed", "depositsReplayed", "firstBalance"])
  })

  it("calls nothing stored before the records load, or while a sweep waits for its claim", () => {
    const unread = replaying([], false)
    unread.replay.milestones.mark("depositsReplayed")
    expect(unread.replay.replay.get()).toEqual({ stored: false })

    const waiting = record({ pendingSweeps: [swept("7")] })
    const { replay, view } = replaying([waiting])
    replay.milestones.mark("depositsReplayed")
    expect(replay.replay.get()).toEqual({ stored: false })
    view.set({ records: [{ ...waiting, claimedInboxIndexes: ["7"] }], loaded: true, failed: false })
    expect(replay.replay.get()).toEqual({ stored: true })
    view.set({
      records: [record({ pendingSweeps: [swept("8", { spent: true })] })],
      loaded: true,
      failed: false,
    })
    expect(replay.replay.get()).toEqual({ stored: true })
  })
})
