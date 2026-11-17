import {
  AddressesPublishingError,
  memoryBackend,
  memoryStore,
  openDatabase,
  type Database,
  type RecordSet,
  type SipaAddresses,
  type SipaDeposit,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { describe, expect, it, vi } from "vitest"
import { depositReplay, openHeldAddress } from "../src/app/sipa"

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

describe("openHeldAddress", () => {
  const SIPA = "0x00000000000000000000000000000000000000aa"
  const NEXT = "0x00000000000000000000000000000000000000bb"

  /** The account's held address over `db`, whose hand-outs give each of `given` in turn. */
  function holding(
    db: Database,
    given: (() => Promise<string>)[] = [],
    { tag = "ada" as string | null, records = [] as SipaDeposit[] } = {},
  ) {
    const depositAddress = vi.fn<SipaAddresses["depositAddress"]>(async (handle) => ({
      address: (await given.shift()!()) as `0x${string}`,
      name: `${handle}.zk.money`,
      source: "derived",
    }))
    const held = openHeldAddress({
      db,
      records: memoryStore<RecordSet<SipaDeposit>>({ records, loaded: true, failed: false }),
      addresses: { depositAddress },
      ...(tag !== null && { tag }),
      account: "0x01",
      now: Date.now,
    })
    return { held, depositAddress }
  }

  it("hands out one address, keeps it, and gives it back after a relaunch", async () => {
    const db = openDatabase(memoryBackend())
    const first = holding(db, [() => Promise.resolve(SIPA)])
    await first.held.handOut()
    await first.held.handOut()
    expect(first.depositAddress).toHaveBeenCalledTimes(1)
    expect(first.held.state.get()).toEqual({
      address: { address: SIPA, name: "ada.zk.money", source: "derived", publishing: false },
      handingOut: false,
      capped: false,
    })
    const relaunched = holding(db)
    await vi.waitFor(() =>
      expect(relaunched.held.state.get().address).toEqual({
        address: SIPA,
        name: "ada.zk.money",
        source: "derived",
      }),
    )
    await relaunched.held.handOut()
    expect(relaunched.depositAddress).not.toHaveBeenCalled()
  })

  it("gives a new address once the held one is dropped, and forgets the dropped one", async () => {
    const db = openDatabase(memoryBackend())
    const { held } = holding(db, [() => Promise.resolve(SIPA), () => Promise.resolve(NEXT)])
    await held.handOut()
    await held.drop()
    expect(held.state.get().address).toBeUndefined()
    await vi.waitFor(async () => expect(await db.get("deposit/heldAddress")).toBeUndefined())
    await held.handOut()
    expect(held.state.get().address?.address).toBe(NEXT)
    await held.drop()
    const relaunched = holding(db)
    await relaunched.held.drop()
    expect(relaunched.held.state.get().address).toBeUndefined()
  })

  it("is capped while the last addresses shown still publish", async () => {
    const publishing = (address: string) =>
      ({
        sipaAddress: address,
        broadcast: {
          kind: "deposit",
          source: { type: "slot" },
          state: "queued",
          createdAt: 1,
          failures: 0,
        },
      } as unknown as SipaDeposit)
    const { held } = holding(
      openDatabase(memoryBackend()),
      [() => Promise.reject(new AddressesPublishingError())],
      { records: [publishing(SIPA), publishing(NEXT)] },
    )
    await held.handOut()
    await Promise.resolve()
    expect(held.state.get()).toEqual({ handingOut: false, capped: true })
  })

  it("keeps a failed hand-out's reason until the next one", async () => {
    const { held } = holding(openDatabase(memoryBackend()), [
      () => Promise.reject(new WalletError("deposit.broadcastFailed")),
      () => Promise.resolve(SIPA),
    ])
    await held.handOut()
    expect(held.state.get()).toEqual({
      handingOut: false,
      capped: false,
      failure: new WalletError("deposit.broadcastFailed"),
    })
    await held.handOut()
    expect(held.state.get().failure).toBeUndefined()
    expect(held.state.get().address?.address).toBe(SIPA)
  })

  it("hands out nothing to an account without a name", async () => {
    const { held, depositAddress } = holding(openDatabase(memoryBackend()), [], { tag: null })
    await expect(held.handOut()).rejects.toMatchObject({ code: "invariant" })
    expect(depositAddress).not.toHaveBeenCalled()
  })
})
