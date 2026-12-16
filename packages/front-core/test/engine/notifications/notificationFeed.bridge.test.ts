// @vitest-environment node
/** A bridge-out stays live while the bridge delivers; a bridge-in rings only for its own ending. */
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { BridgeInRecord } from "../../../src/core/services/crossChain/types"
import { createBridgeIns } from "../../../src/engine/deposits/bridgeIns"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import type { MoveRecord } from "../../../src/engine/moves/moveTransition"
import {
  deriveNotifications,
  selectNotifications,
  type NotificationSources,
} from "../../../src/engine/notifications/notificationFeed"
import type { NotificationState } from "../../../src/engine/notifications/notifications"

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const E18 = 10n ** 18n
const addr = (byte: string) => `0x${byte.repeat(20)}` as const

const burn = (over: Partial<WithdrawalRecord> = {}): WithdrawalRecord =>
  ({
    localId: "w1",
    recipient: addr("e1"),
    amount: "7",
    tokenSymbol: "DAI",
    phase: "done",
    startTime: NOW - 2 * HOUR,
    endTime: NOW - HOUR,
    ...over,
  } as WithdrawalRecord)

const loaded = <T>(records: T[]) => ({ records, loaded: true, failed: false })
const hydrated = <T>(records: T[]) => ({ records, hydrated: true })

const sources = (over: Partial<NotificationSources> = {}): NotificationSources => ({
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  bugReports: [],
  rotations: [],
  bridgeIns: hydrated([]),
  deposits: loaded([]),
  withdrawals: hydrated([]),
  upgrades: { items: [], recipients: new Set(), loaded: true },
  processing: new Map(),
  registrations: [],
  requests: [],
  operations: { ended: [], running: [], records: [] },
  moves: [],
  loaded: true,
  ...over,
})

const ids = (s: NotificationSources) => deriveNotifications(s, new Map(), NOW).map((e) => e.id)

/** Lists `s` with every derived id seen now, as the writer stamps them. */
const select = (s: NotificationSources) =>
  selectNotifications(
    s,
    new Map<string, NotificationState>(
      deriveNotifications(s, new Map(), NOW).map((e) => [e.id, { id: e.id, firstSeenAt: NOW }]),
    ),
    new Map(),
    NOW,
  )

describe("bridge entries", () => {
  it("keeps a bridge-out live while the bridge delivers", () => {
    expect(ids(sources({ withdrawals: hydrated([burn({ phase: "bridging" })]) }))).toEqual([
      "bridge:withdrawal:w1:inflight",
    ])
  })

  // Another device's withdrawal is rebuilt from the chain at `l2_mined`, and the tracker walks it.
  it.each<[string, Partial<WithdrawalRecord>, string[]]>([
    ["before the tracker's first pass", { phase: "l2_mined" }, []],
    ["awaiting its proof, burned an hour ago", { phase: "awaiting_proven" }, ["inflight"]],
    [
      "releasing, isSpent read false",
      { phase: "finalizing_l1", unspentAt: NOW - 1_000 },
      ["inflight"],
    ],
    [
      "releasing for a minute, isSpent read true and the release lookup failed",
      { phase: "finalizing_l1", phaseEnteredAt: NOW - 60_000 },
      [],
    ],
    [
      "awaiting its proof, burned over a day ago",
      { phase: "awaiting_proven", startTime: NOW - 25 * HOUR },
      [],
    ],
    [
      "awaiting its proof, with no block time read",
      { phase: "awaiting_proven", startTimeEstimated: true },
      [],
    ],
  ])("the live rows of a rebuilt withdrawal %s", (_, over, live) => {
    const rebuilt = burn({ rebuilt: true, startTime: NOW - HOUR, endTime: undefined, ...over })
    const expected = live.map((suffix) => `bridge:withdrawal:w1:${suffix}`)
    expect(ids(sources({ withdrawals: hydrated([rebuilt]) }))).toEqual(expected)
  })

  const hash = `0x${"B1".repeat(32)}` as const
  const ID = `bridge-in:${hash.toLowerCase()}`
  const bridged = (over: Partial<BridgeInRecord>): BridgeInRecord => ({
    id: ID,
    originTxHash: hash,
    originChainId: 8453,
    depositor: addr("a1"),
    recipient: addr("d1"),
    symbol: "USDC",
    inputAmount: "20500000",
    outputAmount: (20n * E18).toString(),
    fee: "500000",
    inputDecimals: 6,
    outputSymbol: "DAI",
    outputDecimals: 18,
    status: "pending",
    startTime: NOW - HOUR,
    ...over,
  })

  it("reports a bridge-in's ending once it fills or comes back, nothing while it bridges", () => {
    expect(ids(sources({ bridgeIns: hydrated([bridged({})]) }))).toEqual([])
    const [filled] = select(
      sources({ bridgeIns: hydrated([bridged({ status: "filled", endTime: NOW - 5 })]) }),
    )
    expect(filled).toMatchObject({
      id: `${ID}:filled`,
      about: { kind: "bridgeInEnded" },
      severity: "success",
      timestampMs: NOW - 5,
      target: { type: "bridgeIn.detail", id: ID },
    })
    for (const status of ["refunded", "expired", "failed"] as const)
      expect(
        select(sources({ bridgeIns: hydrated([bridged({ status, endTime: NOW - 5 })]) })),
      ).toMatchObject([{ id: `${ID}:${status}`, severity: "info" }])
  })

  it("reports a payment to someone else ending under its own kind", () => {
    const pays = { payee: "bob" }
    expect(
      select(sources({ bridgeIns: hydrated([bridged({ status: "filled", endTime: 9, pays })]) })),
    ).toMatchObject([{ id: `${ID}:filled`, about: { kind: "paymentBridgeEnded" } }])
  })

  it("reports nothing for a call that was never sent", () => {
    const { originTxHash: _, ...unsent } = bridged({ status: "failed", endTime: NOW - 5 })
    expect(ids(sources({ bridgeIns: hydrated([unsent]) }))).toEqual([])
  })

  it("reports nothing for a bridge-in rebuilt from the chain: another device reported it", () => {
    const rebuilt = bridged({ status: "filled", endTime: NOW - 5, replayed: true })
    expect(ids(sources({ bridgeIns: hydrated([rebuilt]) }))).toEqual([])
  })

  it("reports a sped-up bridge-in's ending once, under its own id", async () => {
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    const resend = `0x${"5e".repeat(32)}` as const
    const { id: _, ...sent } = bridged({})
    const saved = await store.rebuild(sent)
    await store.apply(saved!.id, [
      { type: "sent", originTxHash: resend },
      { type: "reported", status: { status: "filled", fillTxHash: resend }, at: NOW - 5 },
    ])
    const bridgeIns = hydrated([...store.list.get().records])
    expect(select(sources({ bridgeIns }))).toMatchObject([
      { id: `${saved!.id}:filled`, target: { id: saved!.id } },
    ])
  })
})

describe("a vault move's burn", () => {
  const vault = burn({
    localId: "w-vault",
    phase: "finalizing_l1",
    endTime: undefined,
    vaultMove: { holdingId: "fea-vault", nonce: "0x02" },
  })
  const move = { withdrawalLocalId: "w-vault", direction: "out" } as MoveRecord
  const aboutOf = (s: NotificationSources) =>
    deriveNotifications(s, new Map(), NOW).map((e) => e.about)

  it("carries its move's direction while it runs and once it ends, which its record does not hold", () => {
    const live = sources({ withdrawals: hydrated([vault]), moves: [move] })
    expect(aboutOf(live)).toMatchObject([{ kind: "bridgeLive", move: { direction: "out" } }])
    const ended = { ...vault, phase: "done", endTime: NOW - 1 } as WithdrawalRecord
    expect(aboutOf(sources({ withdrawals: hydrated([ended]), moves: [move] }))).toMatchObject([
      { kind: "bridgeEnded", move: { direction: "out" } },
    ])
  })

  it("carries a swap's destination", () => {
    const vaultSwapped = { ...move, intoHoldingId: "fea-vault-b" } as MoveRecord
    expect(
      aboutOf(sources({ withdrawals: hydrated([vault]), moves: [vaultSwapped] })),
    ).toMatchObject([
      { kind: "bridgeLive", move: { direction: "out", intoHoldingId: "fea-vault-b" } },
    ])
  })

  it("names no move for a burn of another kind, or one whose move is not read yet", () => {
    const plain = burn({ localId: "w-vault", phase: "finalizing_l1", endTime: undefined })
    const [other] = aboutOf(sources({ withdrawals: hydrated([plain]), moves: [move] }))
    expect(other).not.toHaveProperty("move")
    const [unread] = aboutOf(sources({ withdrawals: hydrated([vault]) }))
    expect(unread).not.toHaveProperty("move")
  })
})

describe("a deposit's landing", () => {
  const WETH = addr("e7")
  const deposit = (phase: string, over: Record<string, unknown> = {}) =>
    ({
      sipaAddress: addr("d3"),
      recipientL2Address: "0x01",
      phase,
      amountAtomic: String(E18 / 2n),
      tokenSymbol: "ETH",
      tokenAddress: addr("00"),
      rowToken: WETH,
      l1ChainId: 1,
      startTime: NOW - HOUR,
      ...over,
    } as never)
  const targets = (record: never) =>
    deriveNotifications(sources({ deposits: loaded([record]) }), new Map(), NOW).map(
      (e) => e.target,
    )

  it("names the token it settles in once arrived, which opens that account", () => {
    expect(targets(deposit("claimed", { endTime: NOW - 1_000 }))).toMatchObject([
      { landing: { settlesIn: WETH } },
    ])
  })

  it("leaves a deposit still on its way on its detail", () => {
    const [target] = targets(deposit("sweeping"))
    expect(target).toMatchObject({ type: "bridge.txDetail", bridgeKind: "deposit" })
    expect(target).not.toHaveProperty("landing")
  })

  it("leaves a deposit held up for a reason on its detail, which says why", () => {
    const processing = new Map([[addr("d3"), { reason: { kind: "capacity" } }]]) as never
    const [target] = deriveNotifications(
      sources({ deposits: loaded([deposit("sweeping")]), processing }),
      new Map(),
      NOW,
    ).map((e) => e.target)
    expect(target).toMatchObject({ type: "bridge.txDetail", bridgeKind: "deposit" })
    expect(target).not.toHaveProperty("landing")
  })

  // A migration's exit to the deposit address makes its arrival the migration's.
  const exit = burn({ intent: "migration", recipient: addr("d3") })
  const arrived = { endTime: NOW - 1_000 }
  it.each([
    ["a failed deposit", deposit("failed", arrived), []],
    ["a recovered deposit", deposit("recovered", arrived), []],
    ["a migration's arrival", deposit("claimed", arrived), [exit]],
  ])("leaves %s on its detail", (_, record, withdrawals) => {
    const [target] = deriveNotifications(
      sources({ deposits: loaded([record]), withdrawals: hydrated(withdrawals) }),
      new Map(),
      NOW,
    ).map((e) => e.target)
    expect(target).toMatchObject({ type: "bridge.txDetail", bridgeKind: "deposit" })
    expect(target).not.toHaveProperty("landing")
  })
})
