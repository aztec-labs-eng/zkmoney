import { createPace } from "@obsidion/core/cadence"
import {
  memoryStore,
  queries,
  splitShareRequestId,
  type FoundSplit,
  type QueryState,
} from "@obsidion/front-core/headless"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import type { SentRows } from "@obsidion/wallet-features/splits/sharePay"
import { describe, expect, it, vi } from "vitest"
import {
  linkSplitView,
  openLinkSplits,
  type HeldSplit,
  type SplitAccount,
  type SplitPage,
  type SplitRead,
} from "../src/app/linkSplit"

const SEED = new Uint8Array(16).fill(7)
const FRAGMENT = encodeLinkFragment(LinkKind.Split, SEED)
const ALICE = `0x${"0a".repeat(32)}`
const DOLLAR = 10n ** 6n
const NONE_SENT: readonly SentRows[] = [{ records: [], loaded: true, failed: false }]

/** Alice's dinner: she kept $20, Bob owes $20, Cara paid $20, and one open place owes $20. */
const dinner = (over: Partial<FoundSplit> = {}): FoundSplit => ({
  version: 1,
  createdAt: 1_700_000_000_000,
  note: "Dinner",
  token: { address: `0x${"1b".repeat(32)}`, decimals: 6, symbol: "USDC" },
  requester: { tag: "alice", address: ALICE },
  mineAtomic: 20n * DOLLAR,
  shares: [
    { payer: { tag: "bob" }, amountAtomic: 20n * DOLLAR, state: "owed" },
    { payer: { name: "Cara" }, amountAtomic: 20n * DOLLAR, state: "paid" },
    { payer: { open: true }, amountAtomic: 20n * DOLLAR, state: "owed" },
  ],
  cancelled: false,
  ...over,
})

const held = (fragment = FRAGMENT): HeldSplit => ({ kind: "split", id: "split-1", fragment })

const read = (split: FoundSplit | null): SplitRead => ({
  held: held(),
  seed: SEED,
  found: { status: "ready", value: split, refreshing: false },
})

/** A send of the account's that pays share `share` of the dinner. */
const paying = (share: number): readonly SentRows[] => [
  {
    records: [{ action: "send", status: "sent", requestId: splitShareRequestId(SEED, share) }],
    loaded: true,
    failed: false,
  },
]

describe("linkSplitView", () => {
  it.each<[string, Partial<SplitRead>, object]>([
    ["a link still read", {}, { reading: true, signedIn: false }],
    ["a link that carries no split", { refused: "unreadable" }, { reading: false }],
    [
      "a read that failed",
      { seed: SEED, found: { status: "failed", error: new Error("down"), refreshing: false } },
      { reading: false, failed: true },
    ],
  ])("shows %s", (_, over, view) => {
    expect(linkSplitView({ held: held(), ...over }, undefined)).toMatchObject(view)
  })

  it("says a split not on chain yet is missing", () => {
    expect(linkSplitView(read(null), undefined)).toEqual({
      id: "split-1",
      reading: false,
      missing: true,
      signedIn: false,
    })
  })

  it.each<[string, bigint]>([
    ["a zero-amount share", 0n],
    ["a fractional-cent share", 12_345_000n],
  ])("refuses %s as unreadable", (_, amountAtomic) => {
    const share = { payer: { tag: "bob" }, amountAtomic, state: "owed" as const }
    expect(linkSplitView(read(dinner({ shares: [share] })), undefined)).toEqual({
      id: "split-1",
      refused: "unreadable",
      reading: false,
      signedIn: false,
    })
  })

  it("lists a visitor the shares owed, who has paid and the open place, with what pays each", () => {
    const view = linkSplitView(read(dinner()), undefined)
    expect(view).toMatchObject({
      tag: "alice",
      note: "Dinner",
      total: "$80.00",
      people: 4,
      choices: [0],
      paid: [{ name: "alice.zk.money" }, { name: "Cara" }],
      open: 2,
      requesterPin: ALICE,
      signedIn: false,
    })
    expect(view.shares).toEqual([
      {
        name: "bob",
        shown: "$20.00",
        amount: "20",
        paid: false,
        requestId: splitShareRequestId(SEED, 0),
      },
      {
        name: "Cara",
        shown: "$20.00",
        amount: "20",
        paid: true,
        requestId: splitShareRequestId(SEED, 1),
      },
      { shown: "$20.00", amount: "20", paid: false, requestId: splitShareRequestId(SEED, 2) },
    ])
    expect(view).not.toHaveProperty("checking")
  })

  it("offers a signed-in payer whose @tag owes a share that share alone, taken without a pick", () => {
    expect(linkSplitView(read(dinner()), { tag: "Bob", sends: NONE_SENT })).toMatchObject({
      own: true,
      choices: [0],
      paid: [],
      taken: 0,
      signedIn: true,
    })
  })

  it("lets a signed-in payer not on the list pick, once their sends are read", () => {
    const unread = linkSplitView(read(dinner()), {
      tag: "dave",
      sends: [{ records: [], loaded: false, failed: false }],
    })
    expect(unread).toMatchObject({ checking: true, choices: [0], open: 2 })
    const view = linkSplitView(read(dinner()), { tag: "dave", sends: NONE_SENT })
    expect(view).toMatchObject({ choices: [0], open: 2 })
    expect(view).not.toHaveProperty("checking")
    expect(view).not.toHaveProperty("taken")
  })

  it("takes the open place for a payer where the list names nobody still owing", () => {
    const named = dinner().shares
    const split = dinner({ shares: [{ ...named[0]!, state: "paid" }, named[2]!] })
    expect(linkSplitView(read(split), { tag: "dave", sends: NONE_SENT })).toMatchObject({
      choices: [],
      taken: 1,
    })
  })

  it("names the share the account's sends already pay", () => {
    const view = linkSplitView(read(dinner()), { tag: "dave", sends: paying(2) })
    expect(view).toMatchObject({ sent: 2 })
    expect(view).not.toHaveProperty("taken")
  })

  it("says the requester's own split is theirs, and offers them no share", () => {
    const view = linkSplitView(read(dinner()), { tag: "alice", sends: NONE_SENT })
    expect(view).toMatchObject({ mine: true, choices: [0], open: 2 })
    expect(view).not.toHaveProperty("taken")
    expect(view).not.toHaveProperty("checking")
  })

  it("says a split is cancelled, or that everyone has paid", () => {
    const cancelled = linkSplitView(read(dinner({ cancelled: true })), undefined)
    expect(cancelled).toMatchObject({ cancelled: true, choices: [], paid: [] })
    expect(cancelled).not.toHaveProperty("settled")
    const shares = dinner().shares.map((s) => ({ ...s, state: "paid" as const }))
    expect(linkSplitView(read(dinner({ shares })), undefined)).toMatchObject({ settled: true })
  })
})

/** A booted page whose split reads answer with `minute`, and its arrival reads with `arrival`. */
function booted(minute: (seed: string) => Promise<FoundSplit | null>, arrival = minute): SplitPage {
  const query = queries({
    pace: createPace({ signalled: true }),
    visible: memoryStore(true).readonly,
    now: () => 0,
  })
  return {
    splitOf: query<[string], FoundSplit | null>("split", { load: minute, poll: 60_000 }),
    splitArrivalOf: query<[string], FoundSplit | null>("splitArrival", {
      load: arrival,
      poll: 5_000,
      final: (found) => found !== null,
    }),
  }
}

function open(page: SplitPage, link = held()) {
  const shown = memoryStore<HeldSplit | undefined>(link)
  const account = memoryStore<SplitAccount | undefined>(undefined)
  const splits = openLinkSplits({
    shown: shown.readonly,
    page: memoryStore<SplitPage | undefined>(page).readonly,
    account: account.readonly,
  })
  const stop = splits.view.subscribe(() => {})
  return { splits, shown, account, stop }
}

describe("openLinkSplits", () => {
  it("reads the split on the boot's wallet, and again once an account signs in", async () => {
    const load = vi.fn(async (_seed: string) => dinner())
    const { splits, account } = open(booted(load))
    await vi.waitFor(() => expect(splits.view.get()).toMatchObject({ tag: "alice", open: 2 }))
    expect(load.mock.calls[0]?.[0]).toBe(`0x${"07".repeat(16)}`)

    const sends = memoryStore(NONE_SENT)
    account.set({ tag: "bob", sends: sends.readonly })
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(splits.view.get()).toMatchObject({ own: true, taken: 0 }))
    sends.set(paying(0))
    expect(splits.view.get()).toMatchObject({ sent: 0 })
    splits.close()
  })

  it("opens a split not on chain yet once its arrival read finds it", async () => {
    const arrival = vi.fn(async () => dinner())
    const { splits } = open(booted(async () => null, arrival))
    await vi.waitFor(() => expect(splits.view.get()).toMatchObject({ tag: "alice" }))
    expect(arrival).toHaveBeenCalled()
    splits.close()
  })

  it("follows the arrival read once, and stops it when the link closes", () => {
    const state = (value?: null): QueryState<FoundSplit | null> =>
      value === null
        ? { status: "ready", value, refreshing: false }
        : { status: "pending", refreshing: true }
    const arriving = memoryStore(state())
    let following = 0
    const page = {
      splitOf: () => ({ ...memoryStore(state(null)).readonly, refresh: () => {} }),
      splitArrivalOf: () => ({
        get: arriving.get,
        subscribe(listener: () => void) {
          following++
          const off = arriving.subscribe(listener)
          // Following a query starts its read, which changes its state at once.
          arriving.set(state())
          return () => {
            following--
            off()
          }
        },
      }),
    } as unknown as SplitPage
    const { splits } = open(page)
    expect(following).toBe(1)
    splits.close()
    expect(following).toBe(0)
  })

  it("reads a failed split again when the app asks", async () => {
    let down = true
    const { splits } = open(
      booted(async () => {
        if (down) throw new Error("node unreachable")
        return dinner()
      }),
    )
    await vi.waitFor(() => expect(splits.view.get()).toMatchObject({ failed: true }))
    down = false
    splits.readAgain("split-1")
    await vi.waitFor(() => expect(splits.view.get()).toMatchObject({ tag: "alice" }))
    expect(() => splits.readAgain("another")).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
    splits.close()
  })

  it("refuses a link that carries no split's seed, and reads nothing", () => {
    const load = vi.fn(async () => dinner())
    const request = encodeLinkFragment(LinkKind.Request, SEED)
    const { splits, shown } = open(booted(load), held(request))
    expect(splits.view.get()).toMatchObject({ refused: "unreadable", reading: false })
    expect(load).not.toHaveBeenCalled()
    shown.set(undefined)
    expect(splits.view.get()).toBeUndefined()
    splits.close()
  })
})
