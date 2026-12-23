import { describe, expect, it } from "vitest"
import { zeroAddress } from "viem"
import type { OldVersionWithdrawal } from "../../../src/core/migration/OldVersionWithdrawalStorage"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import type { PaylinkRecord } from "../../../src/engine/paylinks/paylinkTransition"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import type { PendingRegistrationRecord } from "../../../src/engine/registration/registrationRecord"
import type { PaymentRequest } from "../../../src/engine/messaging/requests"
import { isNativeEth } from "../../../src/oxide/sipaFunding"
import {
  deriveNotifications,
  notificationsStamped,
  reorgEvents,
  reorgFailedId,
  retiredNotifications,
  selectNotifications,
  type NotificationSources,
} from "../../../src/engine/notifications/notificationFeed"
import {
  NOTIFICATION_WINDOW_MS,
  isOld,
  type NotificationEvent,
  type NotificationState,
} from "../../../src/engine/notifications/notifications"
import type { Transaction } from "../../../src/types/transactions"

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const E18 = 10n ** 18n
const addr = (byte: string) => `0x${byte.repeat(20)}`
const token = {
  address: "0xt",
  name: "DAI",
  symbol: "DAI",
  decimals: 18,
  logo: "",
}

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

const deposit = (over: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: addr("D1"),
    phase: "claimed",
    amount: "20",
    netAmount: (20n * E18).toString(),
    fee: "0",
    inboxIndex: "3",
    startTime: NOW - 2 * HOUR,
    endTime: NOW - HOUR,
    ...over,
  } as SipaDeposit)

const receive = (over: Partial<Transaction> = {}): Transaction =>
  ({
    id: "0xr1",
    action: "receive",
    token,
    amountAtomic: 5n * E18,
    timestamp: NOW - HOUR,
    status: "success",
    txHash: "0xR1",
    ...over,
  } as Transaction)

const paylink = (over: Partial<PaylinkRecord> = {}): PaylinkRecord => ({
  id: "link1",
  flavor: "direct",
  token,
  amountAtomic: 5n * E18,
  timestamp: NOW - 3 * 24 * HOUR,
  payToEmailSecret: "0xs1",
  txHash: "0xP1",
  ...over,
})

const op = (over: Partial<OperationRecord> = {}): OperationRecord => ({
  operationId: "op1",
  flow: "send",
  summary: "$1 to @bo",
  state: "failed",
  cause: "dropped",
  txHash: "0xS1",
  startedAt: NOW - 2 * HOUR,
  endedAt: NOW - HOUR,
  ...over,
})

const loaded = <T>(records: T[]) => ({ records, hydrated: true })

const sources = (over: Partial<NotificationSources> = {}): NotificationSources => ({
  rows: [],
  links: [],
  oldVersionWithdrawals: [],
  bugReports: [],
  rotations: [],
  bridgeIns: { records: [], hydrated: true },
  deposits: loaded([]),
  withdrawals: loaded([]),
  upgrades: { items: [], recipients: new Set(), loaded: true },
  moves: [],
  upgradePricing: { settled: true },
  processing: new Map(),
  registrations: [],
  requests: [],
  contactTags: new Set(),
  operations: { ended: [], running: [], records: [] },
  loaded: true,
  ...over,
})

const ids = (s: NotificationSources, events = new Map<string, NotificationEvent>()) =>
  deriveNotifications(s, events, NOW).map((e) => e.id)

/** Every derived id seen at `at`, as the writer stamps them. */
const seenAll = (s: NotificationSources, events = new Map<string, NotificationEvent>(), at = NOW) =>
  new Map<string, NotificationState>(
    deriveNotifications(s, events, NOW).map((e) => [e.id, { id: e.id, firstSeenAt: at }]),
  )

const select = (s: NotificationSources, state = seenAll(s), events = new Map()) =>
  selectNotifications(s, state, events, NOW)

const eventMap = (...events: NotificationEvent[]) => new Map(events.map((e) => [e.id, e]))

describe("bridge entries", () => {
  it("reports a live withdrawal, then its ending, under their own ids", () => {
    expect(ids(sources({ withdrawals: loaded([burn({ phase: "l2_mined" })]) }))).toEqual([
      "bridge:withdrawal:w1:inflight",
    ])
    const [done] = select(sources({ withdrawals: loaded([burn()]) }))
    expect(done).toMatchObject({
      id: "bridge:withdrawal:w1:done",
      pending: false,
      severity: "success",
      timestampMs: NOW - HOUR,
      target: { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId: "w1" },
    })
  })

  it("has no live row for a burn not yet mined", () => {
    expect(ids(sources({ withdrawals: loaded([burn({ phase: "submitting" })]) }))).toEqual([])
  })

  it("keys a deposit's ending per claim, and its live row by address", () => {
    expect(ids(sources({ deposits: loaded([deposit()]) }))).toEqual([
      `bridge:sipaDeposit:${addr("d1")}:3:done`,
    ])
    expect(ids(sources({ deposits: loaded([deposit({ phase: "sweeping" })]) }))).toEqual([
      `bridge:sipaDeposit:${addr("d1")}:inflight`,
    ])
  })

  it("keeps a swept deposit's live row until it is claimed", () => {
    const swept = { deposits: loaded([deposit({ phase: "pendingClaim", endTime: undefined })]) }
    expect(ids(sources(swept))).toEqual([`bridge:sipaDeposit:${addr("d1")}:inflight`])
  })

  it("leaves a backup passkey rotation's deposit and funding burn to the settings panel", () => {
    const s = sources({
      deposits: loaded([deposit({ intent: "add-passkey" } as Partial<SipaDeposit>)]),
      withdrawals: loaded([burn({ intent: "backup" } as Partial<WithdrawalRecord>)]),
    })
    expect(ids(s)).toEqual([])
  })

  it("leaves a backup passkey funding rebuilt from chain, which names no intent, to the panel too", () => {
    const s = sources({
      deposits: loaded([deposit({ intent: "add-passkey" } as Partial<SipaDeposit>)]),
      withdrawals: loaded([burn({ recipient: addr("d1"), rebuilt: true })]),
    })
    expect(ids(s)).toEqual([])
  })

  it("rings for no deposit to a rotated wallet's previous account, landed or not", () => {
    const previous = `0x${"0D".repeat(32)}`
    const to = (over: Partial<SipaDeposit>) =>
      deposit({ recipientL2Address: previous.toLowerCase(), ...over })
    const deposits = loaded([to({}), to({ phase: "sweeping", sipaAddress: addr("d2") })])
    expect(ids(sources({ deposits, previousAccount: previous }))).toEqual([])
    expect(ids(sources({ deposits }))).toHaveLength(2)
  })

  it("reports a withdrawal of old-version funds pending while it sends, then its outcome", () => {
    const run = (phase: OldVersionWithdrawal["phase"]) =>
      ({
        id: "ov",
        startTime: NOW,
        to: addr("e9"),
        refunds: [],
        phase,
      } as unknown as OldVersionWithdrawal)
    const [sending] = select(sources({ oldVersionWithdrawals: [run("sending")] }))
    expect(sending).toMatchObject({
      id: "old-version-withdrawal:ov",
      pending: true,
      target: { type: "withdraw.oldVersion", id: "ov" },
    })
    const [done] = select(sources({ oldVersionWithdrawals: [run("done")] }))
    expect(done).toMatchObject({ pending: false, severity: "success" })
    const [failed] = select(sources({ oldVersionWithdrawals: [run("failed")] }))
    expect(failed).toMatchObject({ pending: false, severity: "error" })
  })

  it("rings for a bug report once it is fixed, whatever its age, and opens the reports list", () => {
    const report = { id: "bug-staging-0a", text: "Balance didn't update", sentAt: NOW - 720 * HOUR }
    expect(ids(sources({ bugReports: [report] }))).toEqual([])
    const fixed = { ...report, fixedAt: NOW - 72 * HOUR }
    const [entry] = deriveNotifications(sources({ bugReports: [fixed] }), new Map(), NOW)
    expect(isOld(entry!, () => false, NOW)).toBe(false)
    expect(entry).toMatchObject({
      id: "bug-report:fixed:bug-staging-0a",
      severity: "success",
      timestampMs: fixed.fixedAt,
      target: { type: "bugReport.list" },
    })
  })

  it("keeps an earlier claim's unread ending when the address is paid and claimed again", () => {
    const first = {
      inboxIndex: "3",
      sweepTxHash: "0xs3",
      netAmount: (20n * E18).toString(),
      settledAt: NOW - 2 * HOUR,
    }
    const second = { ...first, inboxIndex: "4", sweepTxHash: "0xs4", settledAt: NOW - 5 }
    const done = (index: string) => `bridge:sipaDeposit:${addr("d1")}:${index}:done`
    const once = sources({ deposits: loaded([deposit({ sweeps: [first] } as never)]) })
    expect(ids(once)).toEqual([done("3")])
    const unread = seenAll(once)

    const paidAgain = sources({
      deposits: loaded([deposit({ phase: "sweeping", sweeps: [first] } as never)]),
    })
    expect(ids(paidAgain)).toEqual([`bridge:sipaDeposit:${addr("d1")}:inflight`, done("3")])

    const claimedAgain = sources({
      deposits: loaded([
        deposit({ inboxIndex: "4", endTime: NOW - 5, sweeps: [first, second] } as never),
      ]),
    })
    expect(ids(claimedAgain)).toEqual([done("3"), done("4")])
    const shown = select(claimedAgain, new Map([...unread, ...seenAll(claimedAgain)]))
    expect(shown.map((e) => [e.id, e.read])).toEqual([
      [done("4"), false],
      [done("3"), false],
    ])
    const earlier = shown.find((e) => e.id === done("3"))!
    expect(earlier.timestampMs).toBe(NOW - 2 * HOUR)
    expect(earlier.about).toMatchObject({
      kind: "bridgeEnded",
      item: { record: { inboxIndex: "3", sweepTxHash: "0xs3" } },
    })
    // Opening the earlier claim opens its own payment's row, not the address's latest.
    expect(earlier.target).toMatchObject({ sourceId: `${addr("d1")}:3` })
    expect(shown.find((e) => e.id === done("4"))!.target).toMatchObject({ sourceId: addr("d1") })
  })

  it("reports an earlier claim in the token it credited, whatever funded the address since", () => {
    const first = { inboxIndex: "3", sweepTxHash: "0xs3", netAmount: (20n * E18).toString() }
    const recovered = deposit({
      phase: "recovered",
      tokenAddress: zeroAddress,
      tokenSymbol: "ETH",
      sweeps: [first],
    } as never)
    const earlier = select(sources({ deposits: loaded([recovered]) })).find((e) =>
      e.id.endsWith(":3:done"),
    )!
    expect(earlier.about).toMatchObject({ item: { record: { netAmount: first.netAmount } } })
    const record = (earlier.about as { item: { record: SipaDeposit } }).item.record
    expect(isNativeEth(record.tokenAddress)).toBe(false)
  })

  it("reports a later payment recovered unswept apart from the claim before it", () => {
    const first = { inboxIndex: "3", sweepTxHash: "0xs3", netAmount: (20n * E18).toString() }
    const recovered = deposit({
      phase: "recovered",
      amount: "0.05",
      netAmount: undefined,
      claimedInboxIndexes: ["3"],
      sweeps: [first],
    } as never)
    const done = (index: string) => `bridge:sipaDeposit:${addr("d1")}:${index}:done`
    expect(ids(sources({ deposits: loaded([recovered]) }))).toEqual([done("3"), done("")])
  })

  it("states a waiting deposit's reason on its live row once shown", () => {
    const processing = new Map([[addr("d1"), { reason: { kind: "capacity" } }]]) as never
    const [live] = select(
      sources({ deposits: loaded([deposit({ phase: "sweeping" })]), processing }),
    )
    expect(live.about).toMatchObject({ kind: "bridgeLive", reason: "capacity" })
  })

  it("leaves a registration's deposit and burn to the registration", () => {
    const s = sources({
      deposits: loaded([deposit({ intent: "registration" } as Partial<SipaDeposit>)]),
      withdrawals: loaded([burn({ intent: "registration" } as Partial<WithdrawalRecord>)]),
    })
    expect(ids(s)).toEqual([])
  })

  it("reports a migration once, at its arrival", () => {
    const exit = burn({ intent: "migration", recipient: addr("d1") } as Partial<WithdrawalRecord>)
    const s = sources({ withdrawals: loaded([exit]), deposits: loaded([deposit()]) })
    const [entry] = select(s)
    expect(ids(s)).toEqual([`bridge:sipaDeposit:${addr("d1")}:3:done`])
    expect(entry.about).toMatchObject({ kind: "bridgeEnded", migration: true })
  })

  it("reports a fresh-address group as one withdrawal", () => {
    const legs = [
      burn({ localId: "g", groupId: "0xG1", groupLeg: "gas", phase: "l2_mined" } as never),
      burn({ localId: "f", groupId: "0xG1", groupLeg: "funds", phase: "l2_mined" } as never),
    ]
    expect(ids(sources({ withdrawals: loaded(legs) }))).toEqual([
      "bridge:withdrawal-group:0xg1:inflight",
    ])
  })
})

describe("registration entries", () => {
  const record = (over: Partial<PendingRegistrationRecord> = {}) =>
    ({
      account: "0xACC",
      nameHash: "0xNH",
      l2Address: "0xL2",
      r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
      credentialId: "Y3JlZC1pZC0wMDE",
      sipaAddress: addr("d1"),
      tag: "ada",
      phase: "awaiting_deposit",
      startTime: NOW - 2 * HOUR,
      ...over,
    } as PendingRegistrationRecord)

  it("reports the active wallet's registration live, then registered", () => {
    const s = (over: Partial<PendingRegistrationRecord>, account = "0xl2") =>
      sources({ registrations: [record(over)], account })
    expect(ids(s({}))).toEqual([])
    expect(select(s({ fundedAt: NOW - HOUR }))[0]).toMatchObject({
      id: "registration:0xacc:0xnh:live",
      pending: true,
      about: { kind: "registrationLive", stage: "received", tag: "ada" },
      target: { type: "registration.pending", tag: "ada" },
    })
    expect(select(s({ phase: "confirmed", endTime: NOW - HOUR }))[0]).toMatchObject({
      id: "registration:0xacc:0xnh",
      target: { type: "bridge.txDetail", bridgeKind: "deposit", sourceId: addr("d1") },
    })
    expect(ids(s({ phase: "confirmed" }, "0xother"))).toEqual([])
  })
})

describe("row entries", () => {
  it("reports a receive, and a claimed paylink at the time it was seen claimed", () => {
    const s = sources({
      rows: [receive()],
      links: [paylink({ isClaimed: true, claimedAt: NOW - 1000 })],
    })
    expect(ids(s)).toEqual(["transfer:receive:0xr1", "paylink:claimed:0xp1"])
    expect(select(s).find((e) => e.id === "paylink:claimed:0xp1")?.timestampMs).toBe(NOW - 1000)
  })

  it("reports each receive a transaction carries, and opens its own row", () => {
    const s = sources({ rows: [receive(), receive({ id: "0xr1:1" })] })
    expect(deriveNotifications(s, new Map(), NOW).map((e) => [e.id, e.target])).toEqual([
      ["transfer:receive:0xr1", { type: "transfer.txDetail", txHash: "0xR1" }],
      ["transfer:receive:0xr1:1", { type: "transfer.txDetail", txHash: "0xR1", row: "0xr1:1" }],
    ])
  })

  it("leaves out a transfer from a rotated wallet's previous account", () => {
    const previous = `0x${"0d".repeat(32)}`
    const rows = [receive({ senderL2Address: previous }), receive({ id: "0xr2", txHash: "0xR2" })]
    expect(ids(sources({ rows, previousAccount: `0x${"0D".repeat(32)}` }))).toEqual([
      "transfer:receive:0xr2",
    ])
    expect(ids(sources({ rows }))).toEqual(["transfer:receive:0xr1", "transfer:receive:0xr2"])
  })

  it("leaves out a transfer someone sent to a rotated wallet's previous account", () => {
    const previous = `0x${"0d".repeat(32)}`
    const rows = [
      receive({ from: "ada", recipientL2Address: previous } as Partial<Transaction>),
      receive({
        id: "0xr2",
        txHash: "0xR2",
        recipientL2Address: addr("0a"),
      } as Partial<Transaction>),
    ]
    expect(ids(sources({ rows, previousAccount: `0x${"0D".repeat(32)}` }))).toEqual([
      "transfer:receive:0xr2",
    ])
  })

  it("leaves out the creator's own claim, and counts a claim without a claimer as the chain's", () => {
    const claimed = (claimedBy?: "self" | "chain") =>
      ids(sources({ links: [paylink({ isClaimed: true, claimedBy })] }))
    expect(claimed("self")).toEqual([])
    expect(claimed("chain")).toEqual(["paylink:claimed:0xp1"])
    expect(claimed()).toEqual(["paylink:claimed:0xp1"])
  })

  it("keeps a claim a reorg reverted beside its reversal", () => {
    const reversed = eventMap({
      id: "paylink:claim-reversed:0xp1",
      at: NOW,
      kind: "claimReversed",
      data: { txHash: "0xP1" },
    })
    expect(ids(sources({ links: [paylink()] }), reversed)).toEqual([
      "paylink:claimed:0xp1",
      "paylink:claim-reversed:0xp1",
    ])
  })
})

describe("incoming request entries", () => {
  const share = (over: Partial<PaymentRequest> = {}): PaymentRequest => ({
    id: "0xAB",
    contactTag: "honk",
    amountAtomic: (31n * E18).toString(),
    tokenDecimals: 18,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: NOW - HOUR,
    kind: "contact",
    splitShare: true,
    ...over,
  })
  const others = [
    share({ id: "0xC2", direction: "outgoing" }),
    share({ id: "0xC3", status: "declined" }),
  ]
  const contactTags = new Set(["honk"])
  const listed = (request: PaymentRequest) =>
    deriveNotifications(sources({ requests: [request, ...others], contactTags }), new Map(), NOW)

  it("lists a share it was tagged in while owed and once paid under one id, and no request it made or declined", () => {
    const owed = listed(share())
    const paid = listed(share({ status: "fulfilled" }))
    expect(owed).toHaveLength(1)
    expect(paid.map((e) => e.id)).toEqual(owed.map((e) => e.id))
    expect(owed[0]!.target).toEqual({ type: "request.pay", requestId: "0xAB" })
    expect(paid[0]!.about).toEqual({
      kind: "incomingRequest",
      request: share({ status: "fulfilled" }),
    })
  })

  it("lists a contact's request that is no split share, under its own id", () => {
    const entries = listed(share({ splitShare: undefined }))
    expect(entries.map((e) => e.id)).toEqual(["incoming-request:0xab"])
    expect(entries[0]!.target).toEqual({ type: "request.pay", requestId: "0xAB" })
  })

  it("lists a contact's share, whatever its tag's case, and none from anyone else", () => {
    expect(listed(share({ contactTag: "Honk" }))).toHaveLength(1)
    expect(listed(share({ contactTag: "stranger" }))).toEqual([])
  })

  it("never waits on a share first listed paid after the window, and waits on an owed one", () => {
    const createdAt = NOW - NOTIFICATION_WINDOW_MS - HOUR
    const stamped = (request: PaymentRequest) =>
      notificationsStamped(sources({ requests: [request], contactTags }), new Map(), new Map(), NOW)
    expect(stamped(share({ status: "fulfilled", createdAt }))).toBe(true)
    expect(stamped(share({ createdAt }))).toBe(false)
  })
})

describe("claimed paid entries", () => {
  const request = (over: Partial<PaymentRequest> = {}): PaymentRequest => ({
    id: "0xAB",
    contactTag: "",
    amount: 31,
    asset: "DAI",
    direction: "outgoing",
    status: "pending",
    createdAt: NOW - 2 * HOUR,
    kind: "link",
    claimedPaid: { method: 1, at: NOW - HOUR },
    ...over,
  })
  const listed = (requests: PaymentRequest[]) =>
    deriveNotifications(sources({ requests }), new Map(), NOW)

  it("lists a link or split share its payer said they paid, at when they said it", () => {
    const [link] = listed([request({ status: "fulfilled", paidOutside: true })])
    expect(link).toMatchObject({
      id: "claimed-paid:0xab",
      timestampMs: NOW - HOUR,
      target: { type: "request.share", requestId: "0xAB" },
    })
    const [share] = listed([request({ split: { index: 2, share: 1 } })])
    expect(share!.target).toEqual({ type: "split.detail", index: 2 })
  })

  it("lists no request nobody said was paid, nor a cancelled, unlisted or incoming one", () => {
    expect(
      listed([
        request({ claimedPaid: undefined }),
        request({ id: "0xC1", status: "cancelled" }),
        request({ id: "0xC2", unlisted: true }),
        request({ id: "0xC3", direction: "incoming" }),
      ]),
    ).toEqual([])
  })
})

describe("declined entries", () => {
  const request = (over: Partial<PaymentRequest> = {}): PaymentRequest => ({
    id: "0xAB",
    contactTag: "ada",
    amount: 31,
    asset: "DAI",
    direction: "outgoing",
    status: "declined",
    createdAt: NOW - 2 * HOUR,
    kind: "contact",
    declinedAt: NOW - HOUR,
    ...over,
  })
  const listed = (requests: PaymentRequest[]) =>
    deriveNotifications(sources({ requests }), new Map(), NOW)

  it("lists a request or split share its payer declined, at when they did", () => {
    const [asked] = listed([request()])
    expect(asked).toMatchObject({
      id: "request-declined:0xab",
      timestampMs: NOW - HOUR,
      target: { type: "contact.chat", tag: "ada" },
    })
    const [share] = listed([request({ split: { index: 2, share: 1 } })])
    expect(share!.target).toEqual({ type: "split.detail", index: 2 })
  })

  it("lists none with no time, such as one the user declined, nor one paid after all", () => {
    expect(listed([request({ declinedAt: undefined }), request({ status: "fulfilled" })])).toEqual(
      [],
    )
  })
})

describe("the join", () => {
  it("lists only entries the writer has seen, hides dismissed ones, and reads unread off the state", () => {
    const s = sources({ rows: [receive(), receive({ id: "0xr2", txHash: "0xR2" })] })
    const state = new Map<string, NotificationState>([
      ["transfer:receive:0xr1", { id: "transfer:receive:0xr1", firstSeenAt: NOW, readAt: NOW }],
    ])
    expect(select(s, state).map((e) => [e.id, e.read])).toEqual([["transfer:receive:0xr1", true]])
    state.set("transfer:receive:0xr2", {
      id: "transfer:receive:0xr2",
      firstSeenAt: NOW,
      dismissedAt: NOW,
    })
    expect(select(s, state).map((e) => e.id)).toEqual(["transfer:receive:0xr1"])
  })

  it("keeps a pending row listed whatever its dismissal", () => {
    const s = sources({ withdrawals: loaded([burn({ phase: "l2_mined" })]) })
    const id = "bridge:withdrawal:w1:inflight"
    const state = new Map([[id, { id, firstSeenAt: NOW, dismissedAt: NOW }]])
    expect(select(s, state).map((e) => e.id)).toEqual([id])
  })

  it("lists newest first, an event at its time and an operation at its ending", () => {
    const events = eventMap({
      id: "contact:added:0xc",
      at: NOW - 10,
      kind: "contactAdded",
      data: { address: "0xc", contactId: "0xc" },
    })
    const s = sources({
      rows: [receive({ timestamp: NOW - HOUR })],
      operations: { ended: [op({ endedAt: NOW - 5 })], running: [], records: [] },
    })
    expect(select(s, seenAll(s, events), events).map((e) => e.id)).toEqual([
      "operation:op1",
      "contact:added:0xc",
      "transfer:receive:0xr1",
    ])
  })

  it("lets a running leg stand for its group's live row", () => {
    const leg = burn({
      localId: "f",
      groupId: "0xG1",
      groupLeg: "funds",
      phase: "l2_mined",
      operationId: "op-leg",
    } as never)
    const s = sources({ withdrawals: loaded([leg]) })
    expect(select(s).map((e) => e.id)).toEqual(["bridge:withdrawal-group:0xg1:inflight"])
    const running = {
      ...s,
      operations: { ended: [], running: [op({ operationId: "op-leg" })], records: [] },
    }
    expect(select(running, seenAll(s))).toEqual([])
  })
})

describe("reorg notices", () => {
  const failed: NotificationEvent = {
    id: reorgFailedId("0xS1", 1),
    at: NOW,
    kind: "reorg",
    data: { outcome: "failed", txHash: "0xS1", incoming: true },
  }

  it("stays quiet on a reorg of a move from a rotated wallet's previous account", () => {
    const previous = `0x${"0d".repeat(32)}`
    const rows = [receive({ senderL2Address: previous, txHash: "0xS1" })]
    const events = eventMap(failed)
    expect(ids(sources({ rows, previousAccount: previous }), events)).toEqual([])
    expect(ids(sources({ rows }), events)).toEqual(["transfer:receive:0xs1", failed.id])
  })

  it("keys a failure per episode, and leaves out one from before the window", () => {
    const at = (endTime: number) =>
      reorgEvents(
        [receive({ txHash: "0xS1", status: "failed", reorgEpoch: 1, endTime })],
        [],
        new Map(),
        NOW,
      ).map((report) => report.event)
    expect(at(NOW)).toEqual([failed])
    expect(at(NOW - NOTIFICATION_WINDOW_MS - 1)).toEqual([])
  })

  it("numbers a transaction's episodes by the row the most reorgs moved", () => {
    const rows = [
      receive({ txHash: "0xS1", status: "failed", reorgEpoch: 2, endTime: NOW }),
      receive({ id: "op-1", txHash: "0xS1", status: "failed", reorgEpoch: 1, endTime: NOW }),
    ]
    expect(reorgEvents(rows, [], new Map(), NOW).map((report) => report.event.id)).toEqual([
      reorgFailedId("0xS1", 2),
    ])
  })

  it("names a recent re-inclusion with the failure it answers", () => {
    const at = (endTime: number) =>
      reorgEvents(
        [receive({ txHash: "0xS1", status: "success", reorgEpoch: 1, endTime })],
        [],
        new Map(),
        NOW,
      ).map((report) => [report.event.id, report.answers])
    expect(at(NOW)).toEqual([["reorg:reconfirmed:0xs1:1", failed.id]])
    expect(at(NOW - NOTIFICATION_WINDOW_MS - 1)).toEqual([])
  })

  it("reports a withdrawal's revival for a day, whatever phase the withdrawal has reached", () => {
    const at = (over: Partial<WithdrawalRecord>) =>
      reorgEvents(
        [],
        [
          burn({
            l2TxHash: "0xW1",
            revivedFrom: 1,
            revivedAt: NOW - 60_000,
            phase: "awaiting_proven",
            phaseEnteredAt: NOW,
            ...over,
          }),
        ],
        new Map(),
        NOW,
      ).map((report) => report.event.id)
    expect(at({})).toEqual(["reorg:reconfirmed:0xw1:1"])
    expect(at({ revivedAt: NOW - NOTIFICATION_WINDOW_MS - 1 })).toEqual([])
  })

  it("rings a dropped send once: the operation's entry stands", () => {
    const events = eventMap(failed)
    const alone = sources()
    expect(select(alone, seenAll(alone, events), events).map((e) => e.id)).toEqual([failed.id])
    const covered = sources({ operations: { ended: [op()], running: [], records: [] } })
    expect(select(covered, seenAll(covered, events), events).map((e) => e.id)).toEqual([
      "operation:op1",
    ])
    const sent = op({ state: "settled", cause: undefined })
    const settled = sources({ operations: { ended: [sent], running: [], records: [] } })
    expect(select(settled, seenAll(settled, events), events).map((e) => e.id)).toContain(failed.id)
  })

  it("keeps a covered reorg notice hidden after its operation is read or cleared", () => {
    const events = eventMap(failed)
    for (const over of [{ readAt: NOW }, { readAt: NOW, dismissedAt: NOW }]) {
      const s = sources({ operations: { ended: [op(over)], running: [], records: [] } })
      expect(select(s, seenAll(s, events), events).map((e) => e.id)).not.toContain(failed.id)
    }
  })

  it("drops a failure notice once its withdrawal burn is live again", () => {
    const events = eventMap(failed)
    const s = sources({
      withdrawals: loaded([burn({ phase: "l2_mined", l2TxHash: "0xs1" } as never)]),
    })
    expect(select(s, seenAll(s, events), events).map((e) => e.id)).not.toContain(failed.id)
  })
})

describe("the writer's inputs", () => {
  it("gives each ending its settle time, and a dropped burn none", () => {
    const [ended] = deriveNotifications(sources({ withdrawals: loaded([burn()]) }), new Map(), NOW)
    expect(ended.settledAt).toBe(NOW - HOUR)
    const dropped = burn({ phase: "failed", droppedBurn: true } as Partial<WithdrawalRecord>)
    const [entry] = deriveNotifications(sources({ withdrawals: loaded([dropped]) }), new Map(), NOW)
    expect(entry.settledAt).toBeUndefined()
  })

  it("forgets a failure once its withdrawal is no longer failed", () => {
    expect(retiredNotifications(sources({ withdrawals: loaded([burn()]) }))).toEqual([
      "bridge:withdrawal:w1:failed",
    ])
    expect(
      retiredNotifications(sources({ withdrawals: loaded([burn({ phase: "failed" })]) })),
    ).toEqual([])
    const unread = { records: [burn()], hydrated: false }
    expect(retiredNotifications(sources({ withdrawals: unread }))).toEqual([])
  })
})

describe("the bell's list", () => {
  const done = sources({ withdrawals: loaded([burn()]) })
  const stamped = (s: NotificationSources, state: Map<string, NotificationState>) =>
    notificationsStamped(s, state, new Map(), NOW)

  it("is complete once every source has loaded and the writer has saved each entry it stamps", () => {
    expect(stamped({ ...done, loaded: false }, seenAll(done))).toBe(false)
    expect(stamped(done, new Map())).toBe(false)
    expect(stamped(done, seenAll(done))).toBe(true)
  })

  it("never waits on an entry that settled before the window", () => {
    const old = sources({
      withdrawals: loaded([burn({ endTime: NOW - 2 * NOTIFICATION_WINDOW_MS })]),
    })
    expect(stamped(old, new Map())).toBe(true)
  })
})
