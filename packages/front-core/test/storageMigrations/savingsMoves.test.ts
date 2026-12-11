// @vitest-environment node
// An upgraded device's Savings moves, as the base build wrote them (`savingsStore.base.json`), read
// by the moves store and the replay. The base build's historic import had carried two retired
// rollup's moves into the same database.
import { deploymentHoldings, oxideManifestDeployments } from "@obsidion/core/oxide"
import { isAddressEqual, type Address } from "viem"
import { describe, expect, it, vi } from "vitest"
import { replayPass } from "../../src/core/services/moves/replayMoves"
import { bindRail, type MoveBurn, type MovePorts } from "../../src/core/services/moves/types"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { openDatabase } from "../../src/engine/store/database"
import { savingsHoldingRef } from "../../src/engine/balances/holdings"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import type { MovePhase, MoveRecord } from "../../src/engine/moves/moveTransition"
import { createMoveStore } from "../../src/engine/moves/moves"
import { memoryStore } from "../../src/engine/store/store"
import { decodeRecord, loadRecords } from "../../src/engine/store/persistentStore"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import { selectFeed, type FeedItem, type FeedSources } from "../../src/engine/feed/activityFeed"
import base from "../fixtures/savingsStore.base.json"
import prodReleases from "../fixtures/oxideReleases.v6-prod.json"
import {
  fakeAccount,
  fakeEscrowRoutes,
  fakeL1,
  SKY_FACTORY,
  SKY_HOLDING,
} from "../services/moves/fixtures"

type Case = keyof typeof base.cases
type Stored = { depositScanFloor?: string; depositScanFrom?: string; vault?: { assets: string } }

const [PROD] = oxideManifestDeployments(prodReleases)
const SKY = savingsHoldingRef(deploymentHoldings(PROD!), ["fea-sky-v6"])!
const CURRENT: Record<string, string> = base.databases.current

function open(entries: Record<string, string>) {
  const backend = memoryBackend(new Map(Object.entries(entries)))
  const db = openDatabase(backend)
  const now = () => base.now
  const withdrawals = createWithdrawals({ db, now })
  const moves = createMoveStore(db, { withdrawals: withdrawals.ready, sky: async () => SKY })
  return { backend, db, now, withdrawals, moves }
}

async function converted(entries: Record<string, string> = CURRENT) {
  const opened = open(entries)
  await opened.moves.ready
  const byId = new Map((await loadRecords(opened.moves.view)).map((r) => [r.id, r]))
  return { ...opened, byId }
}

const caseOf = (name: Case) =>
  base.cases[name] as (typeof base.cases)[Case] & Record<string, string>

/** The phase each retired move converts to: one that never settled is `migrated`. */
const RETIRED: [Case, MovePhase][] = [
  ["retiredOpen", "migrated"],
  ["retiredClaimed", "claimed"],
]
const RETIRED_IDS = new Set(RETIRED.map(([name]) => caseOf(name).withdrawalLocalId))
/** This rollup's moves whose burn mined: the chain shows each one. */
const MINED: Case[] = [
  "burned",
  "releasedNoDeposit",
  "depositSeen",
  "claimed",
  "recovered",
  "noFactory",
]

describe("converting the retired moves the base build carried", () => {
  it.each(RETIRED)(
    "converts a %s move to %s, with its escrow, keys and deposit",
    async (name, phase) => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const { byId } = await converted()
      const saved = caseOf(name)
      const stored = JSON.parse(CURRENT[`acct/savingsMoves/${saved.withdrawalLocalId}`]!) as Stored
      const record = byId.get(saved.withdrawalLocalId)!
      expect(record).toMatchObject({
        phase,
        holdingId: "fea-sky-v6",
        rail: "skyEscrow",
        direction: saved.direction,
        amount: BigInt(saved.amount),
        nonce: saved.nonce,
        recipientCommitment: saved.recipientCommitment,
        scanFrom: BigInt(stored.depositScanFloor ?? stored.depositScanFrom!),
        deposit: { inboxIndex: BigInt(saved.inboxIndex), amount: BigInt(saved.depositShares) },
        assets: stored.vault ? BigInt(stored.vault.assets) : undefined,
      })
      if (record.rail !== "skyEscrow") throw new Error("not an escrow move")
      expect(isAddressEqual(record.escrow.factory, base.addresses.factory as Address)).toBe(true)
      expect(isAddressEqual(record.escrow.address, saved.escrow as Address)).toBe(true)
      // The quote keeps the executor's fee the move in paid, and the burn's figures still add up.
      const quote = record.quote!
      const burn = JSON.parse(CURRENT[`acct/withdrawals/${saved.withdrawalLocalId}`]!) as {
        withdrawalFee: string
      }
      expect(quote.withdrawalFee).toBe(BigInt(burn.withdrawalFee))
      expect(quote.relayerTip + quote.withdrawalFee + quote.routed).toBe(record.amount)
    },
  )

  it("skips a damaged move, logging it, and converts the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { byId } = await converted()
    expect(byId.has(caseOf("damaged").withdrawalLocalId)).toBe(false)
    expect(new Set(byId.keys())).toEqual(RETIRED_IDS)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    expect(warn.mock.calls.flat().join(" ")).toMatch(/skipped 1 saved move\(s\): damaged/)
  })

  it("keeps every key the base build wrote, byte for byte", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { backend } = await converted()
    const kept = Object.fromEntries(Object.keys(CURRENT).map((k) => [k, backend.entries.get(k)]))
    expect(kept).toEqual(CURRENT)
  })

  it("converts once: a second open reads the same records", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const first = await converted()
    const again = createMoveStore(first.db, {
      withdrawals: first.withdrawals.ready,
      sky: async () => undefined,
    })
    expect(await loadRecords(again.view)).toEqual([...first.byId.values()])
  })
})

describe("an upgraded device's moves of this rollup", () => {
  it("are not converted, and the replay rebuilds them as it does on a fresh device", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const upgraded = await converted()
    expect(new Set(upgraded.byId.keys())).toEqual(RETIRED_IDS)
    expect(await loadRecords((await converted(base.databases.blobOnly)).moves.view)).toEqual([])

    const l1 = fakeL1()
    const account = fakeAccount(l1)
    const burns: MoveBurn[] = MINED.map((name) => {
      const saved = caseOf(name)
      const nonce = saved.nonce as `0x${string}`
      return {
        rail: "skyEscrow",
        escrow: { factory: SKY_FACTORY, address: saved.escrow as Address, tip: 0n },
        txHash: `0x${nonce.slice(4, 66).padStart(64, "0")}`,
        timestampMs: Number(saved.startTime),
        withdrawalId: nonce,
        amount: BigInt(saved.amount),
        nonce,
        recipientCommitment: l1.commitment(
          account.salts(nonce, "skyEscrow").recipient,
          account.address,
        ),
      }
    })
    const ports: MovePorts = {
      rails: memoryStore([
        bindRail({
          routes: fakeEscrowRoutes(l1),
          holdings: [SKY_HOLDING],
          listed: new Set([SKY_HOLDING.id]),
        }),
      ]).readonly,
      account: { ...account, moveBurns: async () => ({ burns, unread: false }) },
    }
    const signal = new AbortController().signal
    const fresh = open({})
    expect((await replayPass(upgraded, ports, signal)).written).toBe(burns.length)
    expect((await replayPass(fresh, ports, signal)).written).toBe(burns.length)
    const rebuilt = (await loadRecords(upgraded.moves.view)).filter((r) => !RETIRED_IDS.has(r.id))
    expect(rebuilt).toEqual(await loadRecords(fresh.moves.view))
  })
})

/** `entries` with `name`'s saved move and burn edited. */
function edited(
  entries: Record<string, string>,
  name: Case,
  edit: {
    move?: (m: Record<string, unknown>) => void
    burn?: (b: Record<string, unknown>) => void
  },
) {
  const id = caseOf(name).withdrawalLocalId
  const [moveKey, burnKey] = [`acct/savingsMoves/${id}`, `acct/withdrawals/${id}`]
  const move = JSON.parse(entries[moveKey]!) as Record<string, unknown>
  const burn = JSON.parse(entries[burnKey]!) as Record<string, unknown>
  edit.move?.(move)
  edit.burn?.(burn)
  return { ...entries, [moveKey]: JSON.stringify(move), [burnKey]: JSON.stringify(burn) }
}

/** `console.warn` silenced, holding the calls made from here on. */
function warnings() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  warn.mockClear()
  return warn
}

/** Retired moves that pass the shape check and hold a figure or field that does not read. */
const MALFORMED: [string, Case, Parameters<typeof edited>[2]][] = [
  ["an amount that is no whole number", "retiredOpen", { move: (m) => (m.amount = "12.5") }],
  [
    "a deposit with no inbox index",
    "retiredOpen",
    { move: (m) => (m.deposit = { amount: "5", claimed: false }) },
  ],
  [
    "a deposit amount that is no whole number",
    "retiredClaimed",
    { move: (m) => (m.deposit = { inboxIndex: "1", amount: "1e3", claimed: true }) },
  ],
  ["a quote figure that is no number", "retiredOpen", { move: (m) => (m.net = "n/a") }],
  [
    "a search cursor that is no number",
    "retiredOpen",
    { move: (m) => (m.depositScanFloor = "latest") },
  ],
  ["a vault figure that is missing", "retiredClaimed", { move: (m) => (m.vault = {}) }],
  [
    "a recovery with no transactions",
    "retiredOpen",
    { move: (m) => (m.recovered = { to: base.recoveredTo }) },
  ],
  ["no escrow", "retiredOpen", { move: (m) => delete m.escrow }],
  ["no nonce", "retiredClaimed", { move: (m) => delete m.nonce }],
  ["no recipient commitment", "retiredOpen", { move: (m) => delete m.recipientCommitment }],
  ["a burn tip that is no whole number", "retiredOpen", { burn: (b) => (b.relayerTip = "0.42") }],
]

describe("converting what a retired move's records cannot place", () => {
  it("skips a move whose burn is no Sky burn, and converts the rest", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const entries = edited(CURRENT, "retiredOpen", { burn: (b) => delete b.skyMove })
    const { byId } = await converted(entries)
    expect([...byId.keys()]).toEqual([caseOf("retiredClaimed").withdrawalLocalId])
  })

  it.each(MALFORMED)(
    "skips a move with %s, logging it, and converts the rest",
    async (_label, name, edit) => {
      const warn = warnings()
      const entries = edited(CURRENT, name, edit)
      const { byId, backend } = await converted(entries)
      expect(byId.has(caseOf(name).withdrawalLocalId)).toBe(false)
      expect(byId.size).toBe(RETIRED.length - 1)
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
      expect(warn.mock.calls.flat().join(" ")).toMatch(/skipped 1 saved move\(s\): malformed/)
      // As for a damaged move: its old keys stay, and the store's version is saved.
      const kept = Object.fromEntries(Object.keys(entries).map((k) => [k, backend.entries.get(k)]))
      expect(kept).toEqual(entries)
      expect(backend.entries.has("acct/meta/moves")).toBe(true)
    },
  )

  it("logs why a move did not convert, once for its id", async () => {
    const warn = warnings()
    const entries = edited(CURRENT, "retiredOpen", { move: (m) => (m.amount = "12.5") })
    await converted(entries)
    const id = caseOf("retiredOpen").withdrawalLocalId
    const named = warn.mock.calls.filter((call) => call.some((arg) => String(arg).includes(id)))
    expect(named).toHaveLength(1)
    expect(named[0]).toEqual([
      "[unknown]",
      expect.objectContaining({ code: "unknown", detail: id, cause: expect.any(SyntaxError) }),
    ])
  })

  it("logs the malformed moves once, with their count", async () => {
    const warn = warnings()
    const one = edited(CURRENT, "retiredOpen", { move: (m) => (m.amount = "12.5") })
    const two = edited(one, "retiredClaimed", { move: (m) => (m.deposit = { amount: "5" }) })
    const { byId } = await converted(two)
    expect(byId.size).toBe(0)
    const logged = warn.mock.calls
      .map((call) => call.join(" "))
      .filter((l) => /: malformed/.test(l))
    expect(logged).toHaveLength(1)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    expect(logged[0]).toMatch(/skipped 2 saved move\(s\)/)
  })

  it("fails the open with no Sky holding, keeping the old keys for a later open to convert", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const backend = memoryBackend(new Map(Object.entries(CURRENT)))
    const db = openDatabase(backend)
    const withdrawals = createWithdrawals({ db, now: () => base.now })
    const none = createMoveStore(db, { withdrawals: withdrawals.ready, sky: async () => undefined })
    await expect(none.ready).rejects.toMatchObject({ code: "holding.noRoute" })
    expect(backend.entries.has("acct/meta/moves")).toBe(false)
    expect([...backend.entries.keys()].some((k) => k.startsWith("acct/moves/"))).toBe(false)

    const later = createMoveStore(db, { withdrawals: withdrawals.ready, sky: async () => SKY })
    await later.ready
    expect(await loadRecords(later.view)).toHaveLength(RETIRED.length)
    const kept = Object.fromEntries(Object.keys(CURRENT).map((k) => [k, backend.entries.get(k)]))
    expect(kept).toEqual(CURRENT)
  })
})

describe("an upgraded device shows each retired move as the base build did", () => {
  it("lists its row in Savings and Main, in order, each pending or not as before", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { byId } = await converted()
    const moves: MoveRecord[] = [...byId.values()]
    const withdrawals = Object.entries(CURRENT)
      .filter(([key]) => /^acct\/withdrawals\/[^/]+$/.test(key))
      .map(([, raw]) => decodeRecord(raw) as WithdrawalRecord)
    const loaded = <R>(records: R[]) => ({ records, loaded: true, failed: false })
    const sources: FeedSources = {
      rows: loaded([]),
      links: loaded([]),
      operations: loaded([]),
      requests: [],
      deposits: loaded([]),
      withdrawals: { records: withdrawals, hydrated: true },
      bridgeIns: { records: [], hydrated: true },
      upgrades: { items: [], recipients: new Set(), loaded: true },
      moves: loaded(moves),
      movesReplayed: true,
      oldVersionWithdrawals: [],
      processing: new Map(),
      rotations: [],
      catchingUp: false,
      now: base.now,
    }
    const readAt = base.base.arriving.balanceReadAt
    const price = {
      sharePrice: BigInt(base.base.sharePrice),
      shareDecimals: 18,
      assetDecimals: 18,
      readAt: 0,
    }
    const feed = selectFeed(sources, {
      contacts: { rows: [], hydrated: true, failed: false },
      registrations: { records: [] },
      holdingPrices: new Map(moves.map((move) => [move.holdingId, price])),
      balanceReadAt: {
        main: readAt.main,
        holdings: new Map(moves.map((move) => [move.holdingId, readAt.savings])),
      },
    })
    const rows = (items: readonly FeedItem[]) =>
      items.flatMap((i) =>
        i.kind === "move" ? [{ id: i.move.id, pending: i.pending, direction: i.direction }] : [],
      )
    const was = (items: readonly { id: string; pending: boolean; direction: string }[]) =>
      items.flatMap(({ id, pending, direction }) =>
        RETIRED_IDS.has(id) ? [{ id, pending, direction }] : [],
      )
    expect(rows(feed.savings.items)).toEqual(was(base.base.feed.savings))
    expect(rows(feed.items)).toEqual(was(base.base.feed.main))
  })
})
