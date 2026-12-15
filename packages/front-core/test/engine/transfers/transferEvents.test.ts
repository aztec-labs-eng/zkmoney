import { describe, expect, it, onTestFinished, vi } from "vitest"
import { ANCHOR_STEP_BLOCKS as STEP, ANCHOR_STEP_MS } from "@obsidion/sdk"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import {
  TRANSFER_SCAN_CATCH_UP_BLOCKS,
  TRANSFER_SCAN_REORG_MARGIN,
  type ScannedTransferEvent,
  scannedRow,
} from "../../../src/engine/transfers/transferEvents"
import type { MemoryBackend } from "../../../src/engine/store/memoryBackend"
import type { TokenTransaction } from "../../../src/types/transactions"
import { syncCatchUp } from "../../../src/engine/store/catchUp"
import {
  ALICE,
  event,
  harness,
  MALLORY,
  ME,
  STORE_WRITE_FAILED,
  TOKEN,
} from "./transferEventsHarness"

describe("transferEvents", () => {
  it("files a receive with a verified payout lane as a paylink claim, not a receive", async () => {
    const lane = { flavor: "direct" as const, secret: {} as never, fallbackKeyHash: {} as never }
    const h = harness({
      events: [
        event({ paylinkPayout: lane, senderTag: "notme", memo: "lunch" }),
        event({ txHash: "0x" + "02".repeat(32) }),
      ],
    })
    await h.pass()
    expect(h.payouts).toEqual([
      expect.objectContaining({
        action: PaylinkActionEnum.CLAIM,
        txHash: "0x" + "01".repeat(32),
        flavor: "direct",
        memo: "lunch",
        blockNumber: 10,
        timestamp: 10_000,
        networkId: "net",
      }),
    ])
    expect(h.adds.map((a) => a.txHash)).toEqual(["0x" + "02".repeat(32)])
    await h.pass()
    expect(h.payouts).toHaveLength(2) // re-offered each pass; the store upgrades only a plain receive
  })

  it("upgrades a payout filed as a plain receive before its lane was read", async () => {
    const lane = { flavor: "direct" as const, secret: {} as never, fallbackKeyHash: {} as never }
    const h = harness({ events: [event({ paylinkPayout: lane })] })
    await h.transfers.record(
      scannedRow({
        txHash: event().txHash,
        from: ALICE,
        senderL2Address: ALICE,
        to: "me",
        token: { ...TOKEN, name: "DAI", logo: "", amount: 5, price: 1 },
        amountAtomic: 5_000_000n,
        timestamp: 10_000,
        networkId: "net",
      }),
    )
    h.adds.length = 0
    await h.pass()
    expect(h.adds).toEqual([])
    expect(h.payouts.map((p) => p.txHash)).toEqual([event().txHash])
  })

  it("flags catch-up for the cursorless first pass, and clears it when that pass ends", async () => {
    const seen: boolean[] = []
    const listener = (v: boolean) => void seen.push(v)
    const off = syncCatchUp.status.subscribe(() => listener(syncCatchUp.status.get()))
    const h = harness({ events: [event()] })
    await h.pass()
    expect(seen).toEqual([true, false])
    expect(syncCatchUp.status.get()).toBe(false)
    await h.pass()
    expect(seen).toEqual([true, false]) // cursor present: a normal reopen never flags

    // Nested holders (withdrawal rescan, deposit sync) collapse into one true/false pair.
    const endA = syncCatchUp.begin()
    const endB = syncCatchUp.begin()
    endA()
    endA()
    expect(syncCatchUp.status.get()).toBe(true)
    endB()
    expect(seen).toEqual([true, false, true, false])
    off()
  })

  it("holds catch-up only when the cursor lags head by more than the catch-up distance", async () => {
    const seen: boolean[] = []
    const listener = (v: boolean) => void seen.push(v)
    const off = syncCatchUp.status.subscribe(() => listener(syncCatchUp.status.get()))
    let head = 100
    const h = harness({ events: [event()], head: () => head })
    await h.pass() // cursorless first pass
    head = 100 + TRANSFER_SCAN_CATCH_UP_BLOCKS
    await h.pass() // an hours-long gap is still a routine reopen: rows land live
    expect(seen).toEqual([true, false])
    head += TRANSFER_SCAN_CATCH_UP_BLOCKS + 1
    await h.pass() // far behind head: rows land behind the skeleton
    expect(seen).toEqual([true, false, true, false])
    off()
  })

  it("writes a verified receive attributed to the sender's tag and auto-adds the contact", async () => {
    const h = harness({ events: [event({ requestId: "0x" + "0c".repeat(32), memo: "hi" })] })
    await h.pass()
    expect(h.adds).toHaveLength(1)
    expect(h.adds[0]).toMatchObject({
      from: "alice",
      senderL2Address: ALICE,
      to: "me",
      memo: "hi",
      requestId: "0x" + "0c".repeat(32),
      amountAtomic: 5_000_000n,
      blockNumber: 10,
      timestamp: 10_000,
    })
    expect(h.adds[0]!.token).toMatchObject({ address: TOKEN.address, symbol: "DAI", amount: 5 })
    expect(h.registered).toEqual([{ tag: "alice", l2Address: ALICE }])
  })

  it("falls back to the raw address and adds no contact when the tag does not resolve to the sender", async () => {
    const h = harness({ events: [event({ from: MALLORY, senderTag: "alice" })] })
    await h.pass()
    expect(h.adds[0]!.from).toBe(MALLORY)
    expect(h.registered).toEqual([])
  })

  it("skips self-transfers, other accounts' transfers, and already-stored events", async () => {
    const h = harness({
      events: [
        event({ from: ME, txHash: "0x" + "02".repeat(32) }),
        event({ from: ALICE, to: MALLORY, txHash: "0x" + "03".repeat(32) }),
        event(),
      ],
    })
    await h.pass()
    await h.pass()
    expect(h.adds).toHaveLength(1)
  })

  it("files every Transfer event of one transaction once, whichever files first", async () => {
    const [A, B] = ["0x" + "0a".repeat(32), "0x" + "0b".repeat(32)]
    let fail = true
    const h = harness({
      events: [
        event({ amount: "100", requestId: A }),
        event({ from: MALLORY, senderTag: undefined, amount: "200", requestId: B, memo: "b" }),
      ],
      resolve: async () => {
        if (fail) throw new Error("registry down")
        return { l2Address: ALICE }
      },
    })
    await h.pass()
    expect(h.adds.map((a) => a.requestId)).toEqual([B])
    fail = false
    await h.pass()
    await h.pass()
    const rows = (await h.transfers.all()) as TokenTransaction[]
    expect(rows.map((r) => [r.txHash, r.requestId, r.amountAtomic, r.memo]).sort()).toEqual([
      [event().txHash, A, 100n, undefined],
      [event().txHash, B, 200n, "b"],
    ])
  })

  it("keeps the transfer an older build filed under the hash in the hash's row", async () => {
    const h = harness({
      events: [
        event({ amount: "100" }),
        event({ from: MALLORY, senderTag: undefined, amount: "200" }),
      ],
    })
    // That build read only the second transfer, and filed it under the bare hash.
    const token = { ...TOKEN, name: "DAI", logo: "", amount: 0.0002, price: 1 }
    await h.transfers.record(
      scannedRow({
        txHash: event().txHash,
        from: MALLORY,
        senderL2Address: MALLORY,
        to: "me",
        recipientL2Address: ME,
        token,
        amountAtomic: 200n,
        timestamp: 10_000,
        networkId: "net",
      }),
    )
    await h.pass()
    await h.pass()
    const rows = (await h.transfers.all()) as TokenTransaction[]
    expect(rows.map((r) => [r.id, r.amountAtomic]).sort()).toEqual([
      [event().txHash, 200n],
      [`${event().txHash}:1`, 100n],
    ])
  })

  it("skips transfers with the wallet's other account, either way", async () => {
    const h = harness({
      events: [
        event({ txHash: "0x" + "02".repeat(32) }),
        event({ from: ME, to: ALICE, txHash: "0x" + "03".repeat(32) }),
        event({ from: MALLORY, senderTag: undefined, txHash: "0x" + "04".repeat(32) }),
      ],
    })
    await h.pass({}, { ...h.ctx, ownAccount: "0x" + "BB".repeat(32) })
    expect(h.adds).toEqual([
      expect.objectContaining({ senderL2Address: MALLORY, recipientL2Address: ME }),
    ])
  })

  it("adopts a send's recipient tag as a contact once the registry resolves it to the recipient", async () => {
    const h = harness({
      events: [
        event({ from: ME, to: ALICE, recipientTag: "alice", txHash: "0x" + "04".repeat(32) }),
        event({ from: ME, to: MALLORY, recipientTag: "alice", txHash: "0x" + "05".repeat(32) }),
      ],
    })
    await h.pass()
    expect(h.adds.map((a) => a.to)).toEqual([ALICE, MALLORY])
    expect(h.registered).toEqual([{ tag: "alice", l2Address: ALICE }])
  })

  it.each([
    ["fails", () => Promise.reject(new Error("registry down"))],
    ["hangs", () => new Promise<never>(() => {})],
  ])(
    "holds a send's cursor on every pass while the recipient-tag registry read %s",
    async (_, down) => {
      let up = false
      const h = harness({
        events: [event({ from: ME, to: ALICE, recipientTag: "alice" })],
        sourceTimeoutMs: 20,
        resolve: (tag) =>
          up ? Promise.resolve(tag === "alice" ? { l2Address: ALICE } : null) : down(),
      })
      for (let i = 0; i < 5; i++) expect((await h.pass()).complete).toBe(false)
      expect(h.adds).toHaveLength(0)
      expect(await h.cursor()).toBe(0)
      up = true
      expect((await h.pass()).complete).toBe(true)
      expect(h.adds).toEqual([expect.objectContaining({ action: "send", to: ALICE })])
      expect(h.registered).toEqual([{ tag: "alice", l2Address: ALICE }])
    },
  )

  it("writes the account's own sends as send rows; no registry lookup without a recipient tag", async () => {
    const resolve = vi.fn(async () => null)
    const h = harness({
      events: [event({ from: ME, to: ALICE, senderTag: "me", memo: "rent" })],
      resolve,
    })
    await h.pass()
    expect(resolve).not.toHaveBeenCalled()
    expect(h.adds).toHaveLength(1)
    expect(h.adds[0]).toMatchObject({
      action: "send",
      from: "me",
      to: ALICE,
      senderL2Address: ME,
      memo: "rent",
      amountAtomic: 5_000_000n,
      blockNumber: 10,
    })
    expect(h.registered).toEqual([])
  })

  it.each([undefined, "alice"])(
    "keeps rebuilt sends in contact history with saved tag %s",
    async (contactTag) => {
      const h = harness({ contactTag, events: [event({ from: ME, to: ALICE })] })
      await h.pass()
      // The contact chat matches a send by the address it went to.
      expect(h.adds[0]?.to).toBe(ALICE)
    },
  )

  it("holds the cursor when the registry is unavailable and advances it once ingest succeeds", async () => {
    let fail = true
    const h = harness({
      events: [event()],
      resolve: async () => {
        if (fail) throw new Error("registry down")
        return { l2Address: ALICE }
      },
    })
    await h.pass()
    expect(h.adds).toHaveLength(0)
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 101)

    fail = false
    await h.pass()
    expect(h.adds).toHaveLength(1)
    await h.pass()
    expect(h.listIncoming).toHaveBeenLastCalledWith(100 - TRANSFER_SCAN_REORG_MARGIN, 101)
  })

  it("logs an event whose ingest is deferred with its hash", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const h = harness({
      events: [event()],
      resolve: async () => {
        throw new Error("registry down")
      },
    })
    await h.pass()
    expect(h.adds).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(
      "[scan.incomplete]",
      expect.objectContaining({ code: "scan.incomplete", detail: "0x" + "01".repeat(32) }),
    )
    warn.mockRestore()
  })

  it("skips a Transfer whose hash a paylink row already holds", async () => {
    // The paylink escrow pays its claimant with the same token `transfer`, so a claim lands here
    // as an ordinary incoming Transfer. Matching only send/receive rows would file it twice.
    const claimHash = "0x" + "01".repeat(32)
    const h = harness({
      events: [event({ txHash: claimHash }), event({ txHash: claimHash, amount: "1" })],
      otherRowHashes: [claimHash],
    })
    await h.pass()
    expect(h.adds).toHaveLength(0)
  })

  it("defers an event whose block time cannot be read, and dates it by chain once it can", async () => {
    let blockTime: number | undefined = undefined
    const h = harness({ events: [event()], blockTime: () => blockTime })
    await h.pass()
    await h.pass()
    expect(h.adds).toHaveLength(0)
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 101) // cursor held, never stamped 777
    blockTime = 10_000
    await h.pass()
    expect(h.adds.map((a) => a.timestamp)).toEqual([10_000])
  })

  it("holds the cursor for a persistently failing store write and never drops the event", async () => {
    const h = harness({ events: [event()], addThrows: () => true })
    for (let i = 0; i < 6; i++) expect((await h.pass()).error).toBe(STORE_WRITE_FAILED)
    expect(h.adds).toHaveLength(0)
    // Still retrying the same range from block 1 — the event was never abandoned.
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 101)
  })

  it("reads the anchor before the list, so a sync while it lists never moves the cursor", async () => {
    let anchor = 40
    const h = harness({
      head: 1_000,
      anchor: () => anchor,
      list: () => {
        anchor = 900
        return []
      },
    })
    await h.pass()
    expect(await h.cursor()).toBe(40)
  })

  it("never persists the cursor past the PXE anchor, and ingests the gap once it catches up", async () => {
    // Head is the node tip; PXE (pinned during a send) has only synced to 40. A transfer sits at
    // block 70 — beyond the anchor, so PXE cannot return it yet, and below head minus the reorg
    // margin, so a cursor persisted at head would skip it for good.
    let anchor = 40
    const h = harness({
      head: 1_000,
      anchor: () => anchor,
      list: (a, b) => {
        const e = event({ blockNumber: 70 })
        return e.blockNumber >= a && e.blockNumber < b && e.blockNumber <= anchor ? [e] : []
      },
    })
    await h.pass()
    expect(h.adds).toHaveLength(0)
    expect(await h.cursor()).toBe(40)

    // PXE trailed head, so the pass reports no head reached: the next pass rescans, re-triggering
    // the sync, rather than idling.
    const calls = h.listIncoming.mock.calls.length
    expect((await h.pass()).atHead).toBeUndefined()
    expect(h.listIncoming.mock.calls.length).toBe(calls + 1)
    expect(await h.cursor()).toBe(40)

    // Send finished, sync caught up: the block-70 payment lands and the cursor reaches head.
    anchor = 1_000
    await h.pass()
    expect(h.adds).toHaveLength(1)
    expect(await h.cursor()).toBe(1_000)
  })

  it("rewinds the cursor when the anchor regresses below it (PXE store rebuilt)", async () => {
    let anchor = 500
    const events: ScannedTransferEvent[] = []
    const h = harness({
      head: 500,
      anchor: () => anchor,
      list: (a, b) =>
        events.filter((e) => e.blockNumber >= a && e.blockNumber < b && e.blockNumber <= anchor),
    })
    await h.pass()
    expect(await h.cursor()).toBe(500)

    // PXE store wiped: the anchor regresses far below the cursor. Without the rewind, blocks below
    // cursor minus the margin would never be listed again once PXE re-syncs.
    anchor = 0
    await h.pass()
    expect(await h.cursor()).toBe(0)

    // PXE re-syncs and re-decrypts a transfer the old cursor had already passed.
    events.push(event({ blockNumber: 100 }))
    anchor = 500
    await h.pass()
    expect(h.adds).toHaveLength(1)
    expect(await h.cursor()).toBe(500)
  })

  it("rewinds the cursor when head regresses below it", async () => {
    let head = 5000
    const h = harness({ events: [], head: () => head })
    await h.pass()
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 5001)

    // A rebuild deeper than the reorg margin: without the rewind, `from` would stay at
    // 5000 - margin and the surviving blocks below it would never be rescanned.
    head = 4800
    await h.pass()
    await h.pass()
    expect(h.listIncoming).toHaveBeenLastCalledWith(4800 - TRANSFER_SCAN_REORG_MARGIN, 4801)
  })

  it("reads no events while head stands where the last full pass left it", async () => {
    let head = 100
    const h = harness({ events: [], head: () => head })
    expect((await h.pass()).atHead).toBe(100)
    const listed = h.listIncoming.mock.calls.length

    expect(await h.pass({ idleAt: 100 })).toEqual({ complete: true, filed: [] })
    expect(h.listIncoming.mock.calls.length).toBe(listed)

    head = 100 + STEP
    expect((await h.pass({ idleAt: 100 })).atHead).toBe(100 + STEP)
    expect(h.listIncoming.mock.calls.length).toBe(listed + 1)
  })

  it("reads on a wake while the anchor step holds back a routine pass", async () => {
    let head = 100
    const h = harness({ events: [], head: () => head })
    await h.pass()
    const listed = h.listIncoming.mock.calls.length
    head = 101
    expect(await h.pass()).toEqual({ complete: true, filed: [] })
    expect(h.listIncoming.mock.calls.length).toBe(listed)
    expect((await h.pass({ full: true })).atHead).toBe(101)
  })

  it("stamps rows with the scan context's networkId", async () => {
    const h = harness({ events: [event()] })
    await h.pass()
    expect(h.adds[0]!.networkId).toBe("net")
  })

  it("times out a hung source call instead of wedging the pass", async () => {
    const h = harness({ events: [], sourceTimeoutMs: 20 })
    h.source.headBlock = () => new Promise<number>(() => {})
    expect(await h.pass()).toMatchObject({ complete: false, error: { code: "timeout" } })
  })

  it("writes nothing once its pass is stopped, and does not count that as a failure", async () => {
    const h = harness({ events: [event()] })
    const stop = new AbortController()
    stop.abort()
    expect((await h.pass({ signal: stop.signal })).complete).toBe(true)
    expect(h.adds).toEqual([])
    expect(await h.cursor()).toBe(0)
  })

  it("scans history in bounded chunks and persists the cursor per completed chunk", async () => {
    const calls: Array<[number, number]> = []
    const h = harness({ head: 25_000, events: [] })
    h.source.listIncoming = async (a, b) => {
      calls.push([a, b])
      return []
    }
    await h.pass()
    expect(calls).toEqual([
      [1, 10_001],
      [10_001, 20_001],
      [20_001, 25_001],
    ])
  })

  it("under a hold reads at the anchor the wallet holds, at head after a failure, and unheld advances each pass", async () => {
    let head = 25_000
    const h = harness({ head: () => head, events: [] })
    // The wallet's build advanced it to head. Only a fresh read moves the anchor, one sync per move.
    const pxe = { anchor: head, syncs: 0 }
    const readSnapshot = async (_from: number, _to: number, opts?: { fresh?: boolean }) => {
      if (opts?.fresh) {
        pxe.anchor = head
        pxe.syncs++
      }
      return { events: [], anchorBlock: pxe.anchor }
    }
    Object.assign(h.source, { readSnapshot })
    await h.pass({ holdAnchor: true })
    expect([await h.cursor(), pxe.syncs]).toEqual([25_000, 0])
    head = 30_000
    await h.pass({ holdAnchor: true })
    expect([await h.cursor(), pxe.syncs]).toEqual([25_000, 0])
    await h.pass()
    expect([await h.cursor(), pxe.syncs]).toEqual([30_000, 1])
    // A held anchor whose read failed moves to head on the next pass.
    head = 35_000
    const read = h.source.readSnapshot!
    h.source.readSnapshot = async () => Promise.reject(new Error("anchor gone"))
    expect((await h.pass({ holdAnchor: true })).complete).toBe(false)
    h.source.readSnapshot = read
    await h.pass({ holdAnchor: true })
    expect([await h.cursor(), pxe.syncs]).toEqual([35_000, 2])
    await h.pass({ holdAnchor: true })
    expect(pxe.syncs).toBe(2)
  })

  it("moves the anchor to the newest block on a pass's first chunk only", async () => {
    const readSnapshot = vi.fn(async () => ({ events: [], balances: {}, anchorBlock: 25_000 }))
    const h = harness({ head: 25_000, events: [], readSnapshot })
    await h.pass({ full: true })
    expect(readSnapshot.mock.calls).toEqual([
      [1, 10_001, { fresh: true }],
      [10_001, 20_001, { fresh: false }],
      [20_001, 25_001, { fresh: false }],
    ])
  })

  it("reads at head on the first pass after the boot's hold, though head is under a step past it", async () => {
    let head = 1_000
    const read = vi.fn(async () => ({ events: [], balances: {}, anchorBlock: 1_000 }))
    const h = harness({ head: () => head, events: [], readSnapshot: read })
    await h.pass({ holdAnchor: true })
    head = 1_001
    await h.pass()
    expect(read).toHaveBeenLastCalledWith(expect.any(Number), head + 1, { fresh: true })
  })

  it.each([
    ["once head is a step past the last scan", undefined, 999 + STEP, 1_000 + STEP, 0],
    ["once head is a step past a short pass's anchor", 998, 997 + STEP, 998 + STEP, 0],
    ["once a short pass's read is a step old", 998, 1_000, 1_000, ANCHOR_STEP_MS],
  ])("a routine pass reads again %s", async (_, anchor, idle, next, waitMs) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => vi.useRealTimers())
    let head = 1_000
    const read = vi.fn(async () => ({ events: [], balances: {}, anchorBlock: anchor ?? head }))
    const h = harness({ head: () => head, events: [], readSnapshot: read })
    await h.pass()
    head = idle
    await h.pass()
    expect(read).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + waitMs)
    head = next
    await h.pass()
    expect(read).toHaveBeenLastCalledWith(expect.any(Number), head + 1, { fresh: true })
  })

  it("leaves no read due after a pass that deferred an event, so the Task retries on its cadence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => vi.useRealTimers())
    let head = 1_000
    const read = vi.fn(async () => ({
      events: head > 1_000 ? [event({ blockNumber: 1_001 })] : [],
      balances: {},
      anchorBlock: head,
    }))
    // The new block's time is not served yet, so its event defers.
    const h = harness({
      head: () => head,
      readSnapshot: read,
      blockTime: (b) => (b > 1_000 ? undefined : b * 1000),
    })
    await h.pass()
    vi.setSystemTime(Date.now() + ANCHOR_STEP_MS)
    head = 1_002
    expect((await h.pass()).deferred).toBe(true)
    expect(h.scanner.readDueAt()).toBeUndefined()
  })

  it("keeps completed-chunk progress when a later chunk fails", async () => {
    const h = harness({
      head: 15_000,
      resolve: async () => {
        throw new Error("registry down")
      },
    })
    const calls: Array<[number, number]> = []
    // Chunk 1 is clean; chunk 2 carries an event whose ingest fails (registry down).
    h.source.listIncoming = async (a, b) => {
      calls.push([a, b])
      return a > 10_000 ? [event({ blockNumber: 10_500 })] : []
    }
    await h.pass()
    expect(h.adds).toHaveLength(0)
    calls.length = 0
    await h.pass()
    // Resumes from the persisted chunk-1 cursor (minus the reorg margin), not from block 1.
    expect(calls[0]![0]).toBe(10_000 - TRANSFER_SCAN_REORG_MARGIN)
  })

  it("returns the rows earlier chunks filed when a later chunk's read fails", async () => {
    const h = harness({ head: 15_000 })
    const down = new Error("node down")
    h.source.listIncoming = async (a) => {
      if (a > 10_000) throw down
      return [event({ blockNumber: 500 })]
    }
    const result = await h.pass()
    expect(result).toMatchObject({ complete: false, error: down })
    expect(result.filed).toEqual([expect.objectContaining({ txHash: event().txHash })])
  })

  it("rescans the reorg margin without double-inserting", async () => {
    const h = harness({ events: [event()] })
    await h.pass()
    await h.pass()
    await h.pass()
    expect(h.adds).toHaveLength(1)
  })
})

describe("transferEvents cursor scope", () => {
  const UNSCOPED_KEY = `acct/transferScanCursor/net/${ME}`
  const SCOPED_KEY = `acct/transferScanCursor/net/A/${ME}`
  const cursorKeys = (backend: MemoryBackend) =>
    [...backend.entries.keys()].filter((k) => k.startsWith("acct/transferScanCursor/"))

  it("keeps the cursor under the scoped key and never touches the unscoped one", async () => {
    const h = harness({ events: [] })
    const scoped = { ...h.ctx, endpointScope: "A" }
    await h.pass({}, scoped)
    await h.pass({}, scoped)
    expect(cursorKeys(h.backend)).toEqual([SCOPED_KEY])
    expect(h.backend.entries.get(SCOPED_KEY)).toBe("100")
  })

  it("uses the unscoped key without a scope", async () => {
    const h = harness({ events: [] })
    await h.pass()
    expect(cursorKeys(h.backend)).toEqual([UNSCOPED_KEY])
    expect(h.backend.entries.get(UNSCOPED_KEY)).toBe("100")
  })

  it("a scoped scan advances its own cursor; the unscoped scan resumes from its older one", async () => {
    let head = 1_000
    const h = harness({ events: [], head: () => head })
    await h.pass()
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 1_001)

    head = 5_000
    await h.pass({}, { ...h.ctx, endpointScope: "A" })
    expect(h.listIncoming).toHaveBeenLastCalledWith(1, 5_001) // cursorless under A
    expect(h.backend.entries.get(SCOPED_KEY)).toBe("5000")
    expect(h.backend.entries.get(UNSCOPED_KEY)).toBe("1000")

    await h.pass()
    expect(h.listIncoming).toHaveBeenLastCalledWith(1_000 - TRANSFER_SCAN_REORG_MARGIN, 5_001)
    expect(h.backend.entries.get(UNSCOPED_KEY)).toBe("5000")
    expect(h.backend.entries.get(SCOPED_KEY)).toBe("5000")
  })
})
