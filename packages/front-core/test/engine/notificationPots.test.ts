import { describe, expect, it } from "vitest"
import type { PotSignatureRow } from "../../src/core/storages/PotSignatureStore"
import type { PotStatusSnapshot } from "../../src/core/storages/PotStatusStore"
import { deriveNotifications, type NotificationSources } from "../../src/engine/notificationFeed"
import {
  POT_ACTIVITY_WINDOW_MS,
  potActivityEvents,
  potEntries,
  type PotActivityContext,
  type PotGroupRecords,
  type PotSources,
} from "../../src/engine/notificationPots"
import type { PaymentRequest } from "../../src/engine/requests"

const NOW = 1_700_000_000_000
const ago = (ms: number) => NOW - ms

const request = (over: Partial<PaymentRequest>): PaymentRequest => ({
  id: "r1",
  contactTag: "alice",
  amount: 0,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: ago(60_000),
  ...over,
})

const signature = (over: Partial<PotSignatureRow> = {}): PotSignatureRow => ({
  proposalHash: "0xP",
  proposal: {
    action: "close",
    salt: "0x" + "33".repeat(32),
    validUntil: 1_790_000_000,
    legs: [],
    shares: ["1", "2"],
    debits: ["0", "0"],
  } as PotSignatureRow["proposal"],
  memberIndex: 1,
  pubkey: "0xpub",
  signature: "0xsig",
  senderTag: "bob",
  receivedAt: ago(60_000),
  ...over,
})

const POT = { potAddress: "0xPot", fragment: "frag", name: "Trip", threshold: 2 }

const sources = (over: Partial<PotSources>): PotSources => ({
  me: "me",
  requests: [],
  signatures: [],
  groups: [],
  loaded: true,
  ...over,
})

const ids = (s: PotSources) => potEntries(s, NOW).map((e) => e.id)

describe("pot invite entries", () => {
  it("lists an invite waiting on the viewer and opens it", () => {
    const entries = potEntries(
      sources({ requests: [request({ id: "pot-invite-1-ab-me", invite: "split-pot" })] }),
      NOW,
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      about: { kind: "potInvite" },
      target: { type: "pot.invite", requestId: "pot-invite-1-ab-me" },
    })
  })

  it("leaves out answered invites, the viewer's own rows and rows past the window", () => {
    const invite = { invite: "split-pot" } as const
    expect(
      ids(
        sources({
          requests: [
            request({ id: "a", ...invite, status: "accepted" }),
            request({ id: "b", ...invite, contactTag: "Me" }),
            request({ id: "c", ...invite, createdAt: ago(POT_ACTIVITY_WINDOW_MS + 1) }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it("reports a member's answer to the viewer's invite on the pot or group it is for", () => {
    const rows = [
      request({
        id: "pot-invite-1-ab-bob",
        direction: "outgoing",
        invite: "split-pot",
        status: "accepted",
      }),
      request({
        id: "pot-invite-2-cd-eve",
        direction: "outgoing",
        invite: "split-pot",
        status: "declined",
        potKind: "group",
      }),
    ]
    const entries = potEntries(sources({ requests: rows }), NOW)
    expect(entries.map((e) => [e.id, e.target])).toEqual([
      ["pot:joined:pot-invite-1-ab-bob", { type: "pot.activity" }],
      ["pot:declined:pot-invite-2-cd-eve", { type: "group.activity", groupId: "2-cd" }],
    ])
  })

  it("reports a created pot the viewer was invited to, opening its link", () => {
    const entries = potEntries(
      sources({ requests: [request({ id: "pot-link-1-ab", link: "https://w/pot#xyz" })] }),
      NOW,
    )
    expect(entries.map((e) => [e.id, e.target])).toEqual([
      ["pot:created:1-ab", { type: "pot.activity", fragment: "xyz" }],
    ])
  })
})

describe("pot proposal entries", () => {
  const list = (rows: PotSignatureRow[], pot = POT) =>
    potEntries(sources({ signatures: [{ pot, rows }] }), NOW)

  it("credits one proposal to its earliest foreign signer", () => {
    const entries = list(
      [signature({ memberIndex: 2, senderTag: "carol", receivedAt: ago(10_000) }), signature()],
      { ...POT, threshold: 3 },
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]!.about).toMatchObject({ kind: "potProposal", stage: "proposed", by: "bob" })
  })

  it("reports approvals after the viewer's own and the one that completes it", () => {
    const entries = list(
      [
        signature({ memberIndex: 0, mine: true, receivedAt: ago(30_000) }),
        signature({ memberIndex: 1, receivedAt: ago(20_000) }),
        signature({ memberIndex: 2, senderTag: "carol", receivedAt: ago(10_000) }),
      ],
      { ...POT, threshold: 3 },
    )
    expect(entries.map((e) => (e.about.kind === "potProposal" ? e.about.stage : ""))).toEqual([
      "ready",
      "approved",
    ])
  })

  it("never reports the viewer's own signature", () => {
    expect(list([signature({ mine: true })])).toEqual([])
  })

  it("reads only the creator's signature as approval for a creator-only pot", () => {
    const entries = list([signature({ memberIndex: 0, senderTag: "alice" })], {
      ...POT,
      creatorOnly: true,
    })
    expect(entries.map((e) => e.id)).toEqual(["pot:ready:0xpot:0xp"])
  })
})

describe("group entries", () => {
  const group = (over: Partial<PotGroupRecords>): PotGroupRecords => ({
    groupId: "g1",
    name: "Ski",
    view: { expenses: [], voided: [], voids: [], rounds: [], settled: [], malformed: 0 },
    chat: { messages: [], reactions: [], nudges: [], malformed: 0 },
    pots: [],
    ...over,
  })
  const expense = (by: string) => ({
    id: `e-${by}`,
    groupId: "g1",
    payerTag: by,
    description: "",
    amount: 5n,
    between: [by, "me"],
    splitKind: "equal" as const,
    recordedAt: ago(1000),
    recordedBy: by,
    signature: "",
  })

  it("lists another member's cost and leaves the viewer's own out", () => {
    const g = group({
      view: { ...group({}).view, expenses: [expense("bob"), expense("me")] },
    })
    expect(ids(sources({ groups: [g] }))).toEqual(["group:expense:g1:e-bob"])
  })

  it("names the viewer's side of a round and stays silent on a round between others", () => {
    const round = (edges: { fromTag: string; toTag: string; amount: bigint }[], id: string) => ({
      groupId: "g1",
      round: id,
      edges,
      proposedBy: "bob",
      proposedAt: ago(1000),
      signature: "",
    })
    const g = group({
      view: {
        ...group({}).view,
        rounds: [
          round([{ fromTag: "me", toTag: "bob", amount: 3n }], "r1"),
          round([{ fromTag: "eve", toTag: "bob", amount: 3n }], "r2"),
        ],
      },
    })
    const entries = potEntries(sources({ groups: [g] }), NOW)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.about).toMatchObject({
      kind: "group",
      event: { kind: "round", edges: [{ direction: "owe", counterpartyTag: "bob", amount: 3n }] },
    })
  })

  it("opens a pot started in the group on the pot itself", () => {
    const g = group({
      pots: [{ groupId: "g1", potFragment: "pf", by: "bob", startedAt: ago(1000), signature: "" }],
    })
    expect(potEntries(sources({ groups: [g] }), NOW)[0]!.target).toEqual({
      type: "pot.activity",
      fragment: "pf",
    })
  })

  it("says nothing while the viewer's tag is unknown", () => {
    const g = group({ view: { ...group({}).view, expenses: [expense("bob")] } })
    expect(ids(sources({ me: "", groups: [g] }))).toEqual([])
  })
})

describe("pot activity", () => {
  const snapshot = (over: Partial<PotStatusSnapshot>): PotStatusSnapshot => ({
    fragment: "frag",
    name: "Trip",
    memberCount: 2,
    settled: false,
    expiresAt: "0",
    potTotal: "0",
    held: "0",
    contributions: [],
    pendingPayouts: [],
    approvedActions: 0,
    seenAt: NOW,
    ...over,
  })
  const ctx = (over: Partial<PotActivityContext> = {}): PotActivityContext => ({
    me: 0,
    who: (i) => `@m${i}`,
    value: (v) => v,
    decimals: 18,
    runs: [],
    ranHere: false,
    ...over,
  })
  const cents = (n: bigint) => n * 10n ** 16n

  it("reports nothing on a pot's first read", () => {
    expect(potActivityEvents("0xPot", null, snapshot({}), ctx())).toEqual([])
  })

  it("reports another member's add of a cent or more, never the viewer's own", () => {
    const before = snapshot({ added: ["0", "0"] })
    const after = snapshot({ added: [cents(500n).toString(), cents(250n).toString()] })
    const events = potActivityEvents("0xPot", before, after, ctx())
    expect(events.map((e) => e.data)).toEqual([
      {
        pot: "0xpot",
        fragment: "frag",
        name: "Trip",
        activity: { kind: "fund", who: "@m1", amount: cents(250n) },
      },
    ])
    const dust = snapshot({ added: ["0", "1"] })
    expect(potActivityEvents("0xPot", before, dust, ctx())).toEqual([])
  })

  it("reports a payout, waiting on a tap, unless this device ran it", () => {
    const before = snapshot({ potTotal: "9" })
    const after = snapshot({
      settled: true,
      ended: "closed",
      pendingPayouts: [{ memberIndex: 1, amount: "9" }],
    })
    const [event] = potActivityEvents("0xPot", before, after, ctx())
    expect(event).toMatchObject({
      id: "pot:settled:0xpot",
      kind: "potActivity",
      data: { activity: { kind: "settled", refunded: false, amount: 9n, waiting: true } },
    })
    expect(potActivityEvents("0xPot", before, after, ctx({ ranHere: true }))).toEqual([])
  })

  it("reports the refund date passing once, with what comes back to the viewer", () => {
    const before = snapshot({ expiresAt: "100", seenAt: 50_000 })
    const after = snapshot({ expiresAt: "100", seenAt: 200_000, added: ["7", "0"] })
    expect(potActivityEvents("0xPot", before, after, ctx()).map((e) => e.data)).toMatchObject([
      { activity: { kind: "expired", mine: 7n } },
    ])
    expect(potActivityEvents("0xPot", after, { ...after, seenAt: 300_000 }, ctx())).toEqual([])
  })
})

describe("the bell over pot records", () => {
  const base: NotificationSources = {
    rows: [],
    oldVersionWithdrawals: [],
    registrations: [],
    operations: { ended: [], running: [] },
    deposits: { records: [], hydrated: true },
    withdrawals: { records: [], hydrated: true },
    upgrades: { items: [], recipients: new Set(), loaded: true },
    processing: new Map(),
    loaded: true,
  } as unknown as NotificationSources

  it("lists pot entries and pot activity facts", () => {
    const pots = sources({ requests: [request({ id: "pot-invite-1-ab-me", invite: "split-pot" })] })
    const [fact] = potActivityEvents(
      "0xPot",
      {
        fragment: "f",
        memberCount: 1,
        settled: false,
        expiresAt: "0",
        potTotal: "1",
        held: "0",
        contributions: [],
        pendingPayouts: [],
        seenAt: 1,
      },
      {
        fragment: "f",
        memberCount: 1,
        settled: true,
        expiresAt: "0",
        potTotal: "1",
        held: "0",
        contributions: [],
        pendingPayouts: [],
        seenAt: 2,
      },
      { me: 0, who: () => "", value: (v) => v, decimals: 18, runs: [], ranHere: false },
    )
    const listed = deriveNotifications({ ...base, pots }, new Map([[fact!.id, fact!]]), NOW)
    expect(listed.map((e) => [e.id, e.target])).toEqual([
      ["pot:invite:pot-invite-1-ab-me", { type: "pot.invite", requestId: "pot-invite-1-ab-me" }],
      ["pot:settled:0xpot", { type: "pot.activity", fragment: "f" }],
    ])
  })
})
