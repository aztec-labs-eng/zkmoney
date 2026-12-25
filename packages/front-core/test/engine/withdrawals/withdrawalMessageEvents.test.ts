/**
 * A withdrawal's messages through its record's events. Several writers follow one burn: the flow
 * that sends it, the tracker, a release the user sends and the reorg pass. What each learned
 * reaches its own message whatever the order, and one the burn has moved past changes nothing.
 */
import { describe, expect, it } from "vitest"
import type { WithdrawalPhase, WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type {
  MessageOutcome,
  WithdrawalMessage,
} from "../../../src/engine/withdrawals/withdrawalMessage"
import type { MessageIdentity } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import {
  withdrawalTransition,
  type WithdrawalEvent,
} from "../../../src/engine/withdrawals/withdrawalTransition"

const hash = (byte: string) => `0x${byte.repeat(32)}` as const
const [BURN, OTHER_BURN, ID_1, ID_2, ATTESTED] = ["b1", "b2", "1d", "2d", "a7"].map(hash)
const [SENT, RETRY, NEWER, RELEASE] = ["5e", "5f", "6a", "4e"].map(hash)
const ALICE = "0x0000000000000000000000000000000000000001"
const BOB = "0x0000000000000000000000000000000000000002"
const ENDED = 5_000
const NOW = 9_000

const FIRST: WithdrawalMessage = { amount: "5", withdrawalId: ID_1, released: false }
const SECOND: WithdrawalMessage = { amount: "4", withdrawalId: ID_2, released: false }
const PENDING = { hash: SENT, state: "pending" } as const

/** A burn of `messages`, at `phase`. */
const burn = (
  phase: WithdrawalPhase,
  messages: readonly WithdrawalMessage[] = [FIRST, SECOND],
  fields: Partial<WithdrawalRecord> = {},
): WithdrawalRecord => ({
  ...withdrawalRecord({
    localId: "w1",
    phase,
    l2TxHash: BURN,
    recipient: ALICE,
    recipientProvenance: "saved-recipient",
    amount: "9",
    rawAmount: "9",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    startTime: 1_000,
  }),
  ...fields,
  messages,
})

const seen = { l2TxHash: BURN, reorgEpoch: undefined }
const released = (withdrawalId = ID_1) =>
  ({ type: "messageReleased", withdrawalId, ...seen } as const)
const outcome = (outcome: WithdrawalMessage["outcome"] & object) =>
  ({ type: "messageOutcome", withdrawalId: ID_1, outcome, ...seen } as const)
const sent = (hash: typeof SENT, state: "pending" | "succeeded" | "failed", withdrawalId = ID_1) =>
  ({ type: "manualRelease", withdrawalId, release: { hash, state }, ...seen } as const)
const bound = (...ids: { withdrawalId: typeof ID_1; amount?: string }[]) =>
  ({ type: "bound", identities: ids, ...seen } as const)
/** The burn's messages, as the chain holds them. */
const reconciled = (...identities: MessageIdentity[]) =>
  ({ type: "reconciled", identities, ...seen } as const)
const mined = { type: "mined", l2TxHash: BURN, blockNumber: 7 } as const
const failed = {
  type: "submissionFailed",
  failure: { code: "withdrawal.failed" },
  ...seen,
} as const
/** One read of L1 that showed the messages of `ids` spent. */
const settled = (...ids: (typeof ID_1)[]): WithdrawalEvent => ({
  type: "settled",
  spent: ids.map((withdrawalId) => ({
    withdrawalId,
    outcome: { kind: "unknown", l1TxHash: RELEASE },
  })),
  fields: { phase: "done" },
  ...seen,
})

const apply = (record: WithdrawalRecord, event: WithdrawalEvent) =>
  withdrawalTransition(record, event, NOW)
/** `record` after `events`, a refused one leaving it as it is. */
const after = (record: WithdrawalRecord, ...events: WithdrawalEvent[]) =>
  events.reduce((held, event) => apply(held, event) ?? held, record)

describe("what is known of each message", () => {
  it("is the same whichever order it arrives in", () => {
    const events = [
      released(ID_1),
      sent(SENT, "pending", ID_2),
      bound({ withdrawalId: ID_1 }, { withdrawalId: ID_2 }),
      released(ID_2),
      sent(SENT, "succeeded", ID_2),
    ]
    const known = after(burn("finalizing_l1"), ...events)
    expect(known.messages).toMatchObject([
      { withdrawalId: ID_1, released: true },
      { withdrawalId: ID_2, released: true, manualRelease: { hash: SENT, state: "succeeded" } },
    ])
    expect(after(burn("finalizing_l1"), ...[...events].reverse())).toEqual(known)
  })

  it("binds every message at once, by the ID one holds or its amount, and keeps its release", () => {
    const unbound = { amount: "4", released: false }
    const record = after(burn("finalizing_l1", [FIRST, unbound]), released(ID_1))
    const second = { withdrawalId: ID_2, amount: "4", messageHash: ATTESTED }
    // The first is named by the message as it read before its release.
    const next = apply(record, bound(second, { ...FIRST, withdrawalId: ID_1 }))
    expect(next?.messages).toEqual([record.messages[0], { ...unbound, ...second }])

    expect(apply(record, bound(second))).toBeUndefined()
    expect(apply(record, bound({ ...second, amount: "3" }, { withdrawalId: ID_1 }))).toBeUndefined()
  })

  describe("of a burn whose messages take the same amount", () => {
    const unbound = { amount: "4", released: false }
    const record = burn("finalizing_l1", [unbound, SECOND])
    const other = { withdrawalId: ID_1, amount: "4" }
    const second = { withdrawalId: ID_2, amount: "4" }
    const shouted = { ...second, withdrawalId: `0x${ID_2.slice(2).toUpperCase()}` as const }

    it.each([
      ["first", [second, other]],
      ["last", [other, second]],
    ])("binds an ID to the one that holds it, named %s", (_, identities) => {
      expect(apply(record, bound(...identities))?.messages).toEqual([
        { ...unbound, ...other },
        SECOND,
      ])
    })

    it.each([
      ["one ID twice", second, second],
      ["one ID twice, in another case", shouted, second],
      ["an ID nobody holds with no amount", { withdrawalId: ID_1 }, second],
    ])("refuses %s", (_, first, last) => {
      expect(apply(record, bound(first, last))).toBeUndefined()
    })
  })

  it("binds a burn's one message by an ID alone, and not to another amount", () => {
    const one = burn("l2_mined", [{ amount: "4", released: false }])
    expect(apply(one, bound({ withdrawalId: ID_1 }))?.messages).toEqual([
      { amount: "4", withdrawalId: ID_1, released: false },
    ])
    expect(apply(one, bound({ withdrawalId: ID_1, amount: "3" }))).toBeUndefined()
  })

  it("comes whole from the chain where a message has no ID, and keeps the release of one that has", () => {
    const chain = [
      { withdrawalId: ID_2, amount: "3", messageHash: ATTESTED },
      { withdrawalId: ID_1, amount: "6", messageHash: ATTESTED },
    ]
    // The list is of another split of the same burn.
    const lost = burn("finalizing_l1", [FIRST, { amount: "4", released: false }])
    const record = after(lost, released(ID_1))
    const { released: read, outcome: known } = record.messages[0]
    expect(apply(record, reconciled(...chain))?.messages).toEqual([
      { ...chain[0], released: false },
      { ...chain[1], released: read, outcome: known },
    ])
    expect(apply(burn("finalizing_l1"), reconciled(...chain))).toBeUndefined()
  })

  it.each<[string, WithdrawalRecord]>([
    ["failed", burn("failed", [{ released: false }])],
    ["failed since the chain was read", after(burn("submitting", [{ released: false }]), failed)],
    ["done", burn("done", [{ released: true }])],
    ["recovered", burn("recovered", [{ released: true }])],
  ])("takes nothing from the chain once its record is %s", (_, ended) => {
    expect(apply(ended, reconciled({ withdrawalId: ID_1, amount: "9" }))).toBeUndefined()
  })

  it("takes an outcome only once released, and an unknown one never over a settled one", () => {
    const paid = { kind: "paid", beneficiary: ALICE, payout: "4", l1TxHash: RELEASE } as const
    const releasedIn = { blockNumber: "200", logIndex: 4 }
    const waiting = burn("finalizing_l1")
    expect(apply(waiting, outcome(paid))).toBeUndefined()

    const known = after(
      waiting,
      released(),
      outcome({ kind: "unknown", l1TxHash: RELEASE }),
      outcome(paid),
      outcome({ kind: "unknown", l1TxHash: OTHER_BURN, releasedIn }),
    )
    expect(known.messages[0].outcome).toEqual({ ...paid, releasedIn })
  })
})

describe("a withdrawal that ended before a release was read", () => {
  const RECOVERED = { kind: "recovered", beneficiary: BOB, payout: "4", l1TxHash: RELEASE } as const
  const PAID = { ...RECOVERED, kind: "paid", beneficiary: ALICE } as const
  /** `messages` as they ended, once L1 said `found` of each in turn. */
  const ended = (messages: WithdrawalMessage[], ...found: MessageOutcome[]) => {
    const unread = { released: true, outcome: { kind: "unknown" } } as const
    const record = burn(
      "done",
      messages.map((m) => ({ ...m, ...unread })),
      { endTime: ENDED },
    )
    return after(
      record,
      ...found.map((late, i) => ({ ...outcome(late), withdrawalId: [ID_1, ID_2][i] })),
    )
  }

  it.each([
    ["its one release, and names where to", [FIRST], BOB],
    ["every release", [FIRST, SECOND], undefined],
  ])("is recovered since then, once its recovery account took %s", (_, messages, to) => {
    const found = messages.map(() => RECOVERED)
    const { phase, endTime, recoveryTarget, recoveryTxHash } = ended(messages, ...found)
    expect({ phase, endTime, recoveryTarget, recoveryTxHash }).toEqual({
      phase: "recovered",
      endTime: ENDED,
      recoveryTarget: to,
      recoveryTxHash: to && RELEASE,
    })
  })

  it.each([PAID, { kind: "unknown", l1TxHash: RELEASE } as const])(
    "stays done with one release recovered and one $kind",
    (other) => {
      const record = ended([FIRST, SECOND], RECOVERED, other)
      expect(record).toMatchObject({ phase: "done", endTime: ENDED })
      expect(record.recoveryTarget).toBeUndefined()
    },
  )
})

it("no patch reaches a message, not even a whole record read before its release", () => {
  const stale = burn("finalizing_l1")
  const half = after(stale, released(ID_1))
  const patch = (fields: object) =>
    apply(half, { type: "patch", fields: { phase: half.phase, ...fields } })
  expect(patch({ ...stale, amount: "8" })).toEqual({ ...half, amount: "8" })
  expect(patch({ messages: undefined })).toEqual(half)
})

describe("a late writer", () => {
  const cases: [string, WithdrawalRecord, WithdrawalEvent][] = [
    ["bound", burn("l2_mined"), bound({ withdrawalId: ID_1 }, { withdrawalId: ID_2 })],
    [
      "reconciled",
      burn("l2_mined", [{ released: false }]),
      reconciled({ withdrawalId: ID_1 }, { withdrawalId: ID_2 }),
    ],
    ["messageReleased", burn("finalizing_l1"), released()],
    [
      "messageOutcome",
      burn("finalizing_l1", [{ ...FIRST, released: true }]),
      outcome({ kind: "unknown", l1TxHash: RELEASE }),
    ],
    ["settled", burn("finalizing_l1", [{ ...FIRST, released: true }]), settled(ID_1)],
    ["manualRelease", burn("finalizing_l1"), sent(SENT, "pending")],
    ["mined", burn("submitting"), mined],
    ["submissionFailed", burn("submitting"), failed],
    ["stillPending", burn("failed"), { type: "stillPending", ...seen }],
  ]
  it.each(cases)("%s is refused once the burn's hash or epoch moved", (_, record, event) => {
    expect(apply(record, event)).toBeDefined()
    expect(apply({ ...record, reorgEpoch: 1 }, event)).toBeUndefined()
    expect(apply({ ...record, l2TxHash: OTHER_BURN }, event)).toBeUndefined()
    expect(apply({ ...record, reorgEpoch: 1 }, { ...event, reorgEpoch: 1 } as never)).toBeDefined()
  })

  it("of a manual release answers only for the submission the message holds", () => {
    const retried = after(burn("finalizing_l1"), sent(SENT, "pending"), sent(RETRY, "pending"))
    expect(apply(retried, sent(SENT, "failed"))).toBeUndefined()
    expect(apply(retried, sent(SENT, "succeeded"))).toBeUndefined()

    const settled = apply(retried, sent(RETRY, "succeeded"))!
    expect(settled.messages[0].manualRelease).toEqual({ hash: RETRY, state: "succeeded" })
    expect(apply(settled, sent(RETRY, "failed"))).toBeUndefined()
    expect(apply(settled, sent(SENT, "pending"))).toBeUndefined()
  })

  it("of a manual release whose sending was not saved answers over the one before it alone", () => {
    const before = after(burn("finalizing_l1"), sent(SENT, "pending"), sent(SENT, "failed"))
    const result = { ...sent(RETRY, "succeeded"), prior: SENT }
    expect(apply(before, sent(RETRY, "succeeded"))).toBeUndefined()
    expect(apply(before, result)?.messages[0].manualRelease).toEqual(result.release)
    expect(apply(after(before, sent(NEWER, "pending")), result)).toBeUndefined()
  })

  it("of a manual release its wallet sped up names the hash that mined, unless one was sent since", () => {
    const pending = after(burn("finalizing_l1"), sent(SENT, "pending"))
    const result = { ...sent(NEWER, "succeeded"), sent: SENT }
    expect(apply(pending, result)?.messages[0].manualRelease).toEqual(result.release)
    expect(apply(after(pending, sent(RETRY, "pending")), result)).toBeUndefined()
  })

  it.each([
    "l2_mined",
    "awaiting_proven",
    "finalizing_l1",
    "swapping",
    "bridging",
    "recoverable",
    "recovered",
    "done",
    "failed",
  ] as const)("neither rewinds nor fails a burn at %s", (phase) => {
    expect(apply(burn(phase), mined)).toBeUndefined()
    expect(apply(burn(phase), failed)).toBeUndefined()
  })
})

describe.each([
  ["one message", [FIRST]],
  ["several messages", [FIRST, SECOND]],
])("a sent burn of %s", (_, messages) => {
  it("does not fail once L1 released any of it, whatever its writer had read", () => {
    const sent = burn("submitting", messages)
    const patched = { type: "patch", fields: { phase: "failed" } } as const
    for (const event of [failed, patched]) {
      expect(apply(sent, event)).toMatchObject({ phase: "failed" })
      expect(apply(after(sent, released(ID_1)), event)).toBeUndefined()
    }
  })
})

describe("a burn of several messages", () => {
  it("keeps each one's amount as it is mined", () => {
    const sending = burn("submitting", [FIRST, SECOND], { l2TxHash: undefined })
    const waiting = after(sending, { type: "stamped", l2TxHash: BURN }, mined)
    expect(waiting).toMatchObject({ phase: "l2_mined", messages: [FIRST, SECOND] })
  })

  it("is past its release only on one read that shows all of it spent", () => {
    const half = after(burn("finalizing_l1"), released(ID_1))
    expect(apply(half, settled(ID_1, ID_2))).toBeUndefined()

    const all = after(half, released(ID_2))
    expect(apply(all, settled(ID_2))).toBeUndefined()
    expect(apply(all, { type: "patch", fields: { phase: "done" } })).toBeUndefined()
    const outcome = { kind: "unknown", l1TxHash: RELEASE }
    expect(apply(all, settled(ID_2, ID_1))).toMatchObject({
      phase: "done",
      messages: [
        { ...FIRST, released: true, outcome },
        { ...SECOND, released: true, outcome },
      ],
    })
  })

  it("is not demoted once L1 released one of them", () => {
    const half = after(burn("finalizing_l1"), released(ID_2))
    for (const event of [
      { type: "demoted" },
      { type: "demoted", droppedBurn: true },
      { type: "burnDropped", at: 50 },
    ] as const)
      expect(apply(half, event)).toBeUndefined()
  })
})

describe("a new epoch", () => {
  const manual = [{ ...FIRST, messageHash: ATTESTED, manualRelease: PENDING }, SECOND]
  const dropped = burn("failed", manual, { droppedBurn: true })
  const kept = [{ withdrawalId: ID_1, messageHash: ATTESTED }, { withdrawalId: ID_2 }]
  const cleared = [{ withdrawalId: undefined, messageHash: undefined }, { withdrawalId: undefined }]

  it.each<[string, WithdrawalRecord, WithdrawalEvent, object[]]>([
    ["a demotion", burn("finalizing_l1", manual), { type: "demoted" }, kept],
    ["a drop", burn("l2_mined", manual), { type: "demoted", droppedBurn: true }, kept],
    ["a revival", dropped, { type: "revived" }, kept],
    ["a burn still pending", dropped, { type: "stillPending", ...seen }, kept],
    [
      "a second transaction",
      burn("submitting", manual),
      { type: "stamped", l2TxHash: OTHER_BURN },
      cleared,
    ],
  ])("starts with %s, which drops what was sent and read of each message", (_, was, event, ids) => {
    const next = apply(was, event)!
    expect(next.reorgEpoch).toBe(1)
    expect(next.messages).toMatchObject(
      ids.map((id) => ({ ...id, released: false, outcome: undefined, manualRelease: undefined })),
    )
    expect(next.messages.map((m) => m.amount)).toEqual(["5", "4"])
  })

  it("does not start with the burn's first transaction, or the same one again", () => {
    const first = after(burn("submitting", [FIRST], { l2TxHash: undefined }), {
      type: "stamped",
      l2TxHash: BURN,
    })
    expect(after(first, { type: "stamped", l2TxHash: BURN })).toEqual(first)
    expect(first.reorgEpoch).toBeUndefined()
  })

  it("alone drops a burn's requests and its expiry", () => {
    const expiresAtMs = 5_000
    const requests = ["0xfeed01", "0xfeed02"] as const
    const identities = [FIRST, SECOND].map((m, i) => ({
      withdrawalId: m.withdrawalId!,
      finalizationRequest: requests[i],
    }))
    const sent = { type: "stamped", l2TxHash: BURN, expiresAtMs } as const
    const known = after(burn("submitting"), sent, { type: "bound", identities, ...seen })
    const holds = (record: WithdrawalRecord) => [
      record.expiresAtMs,
      ...record.messages.map((m) => m.finalizationRequest),
    ]
    expect(holds(known)).toEqual([expiresAtMs, ...requests])

    const { expiresAtMs: _, ...again } = sent
    expect(after(known, again)).toEqual(known)
    expect(after(known, { ...again, expiresAtMs: 6_000 }).expiresAtMs).toBe(6_000)
    expect(holds(after(known, { ...again, l2TxHash: OTHER_BURN }))).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })
})
