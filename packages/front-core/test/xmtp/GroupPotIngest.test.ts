import { describe, expect, it, vi } from "vitest"
import {
  GroupLedgerIngest,
  GroupLedgerStore,
  buildSettlementPlan,
  groupNets,
  type GroupEntryVerifier,
  type GroupLedgerRoster,
  type PotPayoutEvidence,
} from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

// Fragments here are JSON, so the tests need no keys.
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decodePaylinkInline: (fragment: string) => JSON.parse(fragment),
  encodePotPubkey: (pubkey: unknown) => String(pubkey),
}))

const GROUP = "g1"
const PEER = "0xpeer"
const SIG = "0x" + "ab".repeat(64)

const roster: GroupLedgerRoster = {
  memberTags: ["alice", "bob", "carol"],
  signerPubkeys: ["0xpk-alice", "0xpk-bob", "0xpk-carol"],
}

const fragment = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    paylinkType: "paylinkSplit",
    potGroupId: GROUP,
    members: ["0x1", "0x2", "0x3"],
    memberTags: ["carol", "alice", "bob"],
    signerPubkeys: ["0xpk-carol", "0xpk-alice", "0xpk-bob"],
    ...overrides,
  })

const potWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-pot",
  requestId: "grp-pot-g1-1",
  groupId: GROUP,
  potFragment: fragment(),
  name: "Flights",
  by: "carol",
  startedAt: 1_700_000_000_000,
  senderTag: "carol",
  signature: SIG,
  ...overrides,
})

const expenseWire = {
  kind: "group-expense",
  requestId: "grp-exp-g1-e1",
  groupId: GROUP,
  expenseId: "e1",
  payerTag: "alice",
  description: "dinner",
  amountAtomic: "6000",
  between: ["alice", "bob", "carol"],
  splitKind: "equal",
  recordedAt: 1_700_000_000_000,
  recordedBy: "alice",
  senderTag: "alice",
  signature: SIG,
}

function harness(payouts: PotPayoutEvidence[] = [], edgeSigner?: string) {
  const store = new GroupLedgerStore(new InMemoryStorageAdapter())
  const checked: string[] = []
  const ok = async (_: unknown, pubkey: string) => (checked.push(pubkey), true)
  const verifier: GroupEntryVerifier = {
    verifyExpense: ok,
    verifyVoid: ok,
    verifyRound: ok,
    verifySettledEdge: async (_, pubkey) => (
      checked.push(pubkey), edgeSigner === undefined || pubkey === edgeSigner
    ),
    verifyMessage: ok,
    verifyReaction: ok,
    verifyNudge: ok,
    verifyPot: ok,
  }
  const ingest = new GroupLedgerIngest(
    store,
    { resolveGroupRoster: async () => roster },
    {
      resolveTagIdentity: async (tag: string) => ({
        xmtpAddress: PEER,
        l2Address: roster.memberAddresses?.[roster.memberTags.indexOf(tag)],
      }),
    },
    undefined,
    verifier,
    { resolvePotPayouts: async (_g, round) => payouts.filter((p) => p.round === round) },
  )
  return { store, ingest, checked }
}

describe("GroupLedgerIngest — group pots", () => {
  it("attaches a pot whose roster is the group's", async () => {
    const h = harness()
    expect(await h.ingest.ingest(potWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-pot",
    })
    expect(await h.store.listPots(GROUP)).toEqual([
      expect.objectContaining({ potFragment: fragment(), name: "Flights", by: "carol" }),
    ])
    expect(h.checked).toEqual(["0xpk-carol"])
    expect(await h.ingest.ingest(potWire(), [PEER])).toEqual({ status: "duplicate" })
  })

  it.each([
    ["for another group", { potFragment: fragment({ potGroupId: "g2" }) }],
    ["with an outsider", { potFragment: fragment({ memberTags: ["carol", "alice", "mallory"] }) }],
    [
      "started by someone not in it",
      { potFragment: fragment({ memberTags: ["alice", "bob", "alice"] }) },
    ],
    ["that is not a pot", { potFragment: fragment({ paylinkType: "paylinkDirect" }) }],
    [
      "with another key behind a member's tag",
      { potFragment: fragment({ signerPubkeys: ["0xpk-carol", "0xpk-alice", "0xpk-mallory"] }) },
    ],
  ])("refuses a pot %s", async (_label, overrides) => {
    const h = harness()
    expect(await h.ingest.ingest(potWire(overrides), [PEER])).toMatchObject({ status: "ignored" })
    expect(await h.store.listPots(GROUP)).toEqual([])
  })

  it("refuses a pot with another account behind a member's tag", async () => {
    const h = harness()
    roster.memberAddresses = ["0x2", "0x3", "0x1"]
    try {
      expect(await h.ingest.ingest(potWire(), [PEER])).toEqual({
        status: "accepted",
        kind: "group-pot",
      })
      roster.memberAddresses = ["0x2", "0x9", "0x1"]
      const other = potWire({ requestId: "grp-pot-g1-2", startedAt: 2 })
      expect(await h.ingest.ingest(other, [PEER])).toMatchObject({ status: "ignored" })
    } finally {
      delete roster.memberAddresses
    }
  })
})

describe("GroupLedgerIngest — a pot this wallet started on its other device", () => {
  const own = { tag: "carol", l2Address: "0x1" }

  it("attaches it though this device's roster lacks a member the starting device had", async () => {
    const h = harness()
    const withNewcomer = potWire({
      potFragment: fragment({
        members: ["0x1", "0x2", "0x3", "0x4"],
        memberTags: ["carol", "alice", "bob", "dave"],
        signerPubkeys: ["0xpk-carol", "0xpk-alice", "0xpk-bob", "0xpk-dave"],
      }),
    })
    expect(await h.ingest.ingest(withNewcomer, ["0xpeeralice"], own)).toEqual({
      status: "accepted",
      kind: "group-pot",
    })
    expect(h.checked).toEqual(["0xpk-carol"])
    expect(await h.ingest.ingest(withNewcomer, ["0xpeeralice"], own)).toEqual({
      status: "duplicate",
    })
    // The same entry from a peer is still checked against the roster.
    const peer = harness()
    expect(await peer.ingest.ingest(withNewcomer, [PEER])).toMatchObject({ status: "ignored" })
  })
})

describe("GroupLedgerIngest — edges a pot payout settled", () => {
  const setup = async (payoutShares: bigint[] = [5000n, 1000n, 1000n], edgeSigner?: string) => {
    const probe = harness()
    await probe.ingest.ingest(expenseWire, [PEER])
    const plan = buildSettlementPlan({
      groupId: GROUP,
      roster: roster.memberTags,
      expenses: await probe.store.listExpenses(GROUP),
    })
    const h = harness(
      [{ round: plan.round, memberTags: roster.memberTags, shares: payoutShares }],
      edgeSigner,
    )
    await h.ingest.ingest(expenseWire, [PEER])
    const edge = (overrides: Record<string, unknown> = {}) => ({
      kind: "group-settled",
      requestId: "grp-settled-g1-0xpay",
      groupId: GROUP,
      fromTag: "bob",
      toTag: "alice",
      amountAtomic: "2000",
      txHash: "0x" + "cd".repeat(32),
      round: plan.round,
      senderTag: "carol",
      signature: SIG,
      ...overrides,
    })
    return { h, plan, edge }
  }

  it("records every edge of the plan when whoever ran the payout announces it", async () => {
    const { h, plan, edge } = await setup()
    h.checked.length = 0
    expect(await h.ingest.ingest(edge(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-settled",
    })
    expect(h.checked).toEqual(["0xpk-carol"])
    await h.ingest.ingest(edge({ fromTag: "carol", requestId: "r2" }), [PEER])
    const ledger = await h.store.list(GROUP)
    expect(ledger.settled.map((s) => s.round)).toEqual([plan.round, plan.round])
    expect(groupNets(ledger.expenses, roster.memberTags, ledger.settled).map((m) => m.net)).toEqual(
      [0n, 0n, 0n],
    )
  })

  it("records a payout's edges for a round someone already opened in Settle up", async () => {
    const { h, plan, edge } = await setup(undefined, "0xpk-carol")
    await h.store.addRound(GROUP, {
      groupId: GROUP,
      round: plan.round,
      edges: plan.edges,
      proposedBy: "alice",
      proposedAt: 1,
      signature: SIG,
    })
    // Carol ran the payout and signs bob's edge; bob's own key does not verify it.
    expect(await h.ingest.ingest(edge(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-settled",
    })
    expect((await h.store.list(GROUP)).settled).toHaveLength(1)
  })

  it("refuses an edge signed by neither its payer nor a payout's runner", async () => {
    const { h, plan, edge } = await setup(undefined, "0xpk-mallory")
    await h.store.addRound(GROUP, {
      groupId: GROUP,
      round: plan.round,
      edges: plan.edges,
      proposedBy: "alice",
      proposedAt: 1,
      signature: SIG,
    })
    expect(await h.ingest.ingest(edge(), [PEER])).toMatchObject({ status: "ignored" })
    expect((await h.store.list(GROUP)).settled).toEqual([])
  })

  it("refuses an edge when no approved payout settles its round", async () => {
    const { h, edge } = await setup()
    expect(await h.ingest.ingest(edge({ round: "0xother" }), [PEER])).toEqual({
      status: "ignored",
      reason: "settlement-plan-mismatch",
    })
  })

  it("refuses an edge whose amount differs from the plan", async () => {
    const { h, edge } = await setup()
    expect(await h.ingest.ingest(edge({ amountAtomic: "6000" }), [PEER])).toMatchObject({
      reason: "settlement-plan-mismatch",
    })
  })

  it("refuses an edge when the payout did not cover what the tab owed", async () => {
    const { h, edge } = await setup([1000n, 3000n, 3000n])
    expect(await h.ingest.ingest(edge(), [PEER])).toMatchObject({
      reason: "settlement-plan-mismatch",
    })
    expect((await h.store.list(GROUP)).settled).toEqual([])
  })
})
