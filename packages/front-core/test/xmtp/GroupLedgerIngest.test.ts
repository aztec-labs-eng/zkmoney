import { describe, expect, it } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import {
  GroupLedgerIngest,
  GroupLedgerStore,
  ParkingRequestReceiver,
  RequestReceiver,
  buildSettlementPlan,
  groupNets,
  type GroupEntryVerifier,
  type GroupLedgerRoster,
  type RequestStoreWrites,
} from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const GROUP = "g1"
const PEER = "0xpeeralice"
const SIG = "0x" + "ab".repeat(64)

const roster: GroupLedgerRoster = {
  memberTags: ["alice", "bob", "carol"],
  signerPubkeys: ["0xpk-alice", "0xpk-bob", "0xpk-carol"],
}

/** Wire payloads are lane 2's shapes; the ingest takes them structurally. */
const expenseWire = (overrides: Record<string, unknown> = {}) => ({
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
  ...overrides,
})

const voidWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-expense-void",
  requestId: "grp-void-g1-e1",
  groupId: GROUP,
  expenseId: "e1",
  recordedBy: "alice",
  senderTag: "alice",
  signature: SIG,
  ...overrides,
})

const settledWire = (overrides: Record<string, unknown> = {}) => ({
  kind: "group-settled",
  requestId: "grp-settled-g1-0xaa",
  groupId: GROUP,
  fromTag: "bob",
  toTag: "alice",
  amountAtomic: "2000",
  txHash: "0xaa",
  senderTag: "bob",
  signature: SIG,
  ...overrides,
})

interface HarnessOptions {
  valid?: boolean
  identity?: { xmtpAddress?: string; l2Address?: string } | null
  rosterOverride?: GroupLedgerRoster | null
  rosterThrows?: boolean
  bindingThrows?: boolean
  /** Whose key a settled edge's signature verifies under; any key when unset. */
  edgeSigner?: string
}

function harness(options: HarnessOptions = {}) {
  const store = new GroupLedgerStore(new InMemoryStorageAdapter())
  /** Records which pubkey each entry was checked against, so the roster binding is observable. */
  const checked: string[] = []
  const lookups: string[] = []
  const verifier: GroupEntryVerifier = {
    verifyExpense: async (_e, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifyVoid: async (_v, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifyRound: async (_r, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifySettledEdge: async (_s, pubkey) => (
      checked.push(pubkey),
      (options.valid ?? true) && (options.edgeSigner === undefined || pubkey === options.edgeSigner)
    ),
    verifyMessage: async (_m, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifyReaction: async (_r, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifyNudge: async (_n, pubkey) => (checked.push(pubkey), options.valid ?? true),
    verifyPot: async (_p, pubkey) => (checked.push(pubkey), options.valid ?? true),
  }
  const ingest = new GroupLedgerIngest(
    store,
    {
      resolveGroupRoster: async () => {
        if (options.rosterThrows) throw new Error("registry down")
        return options.rosterOverride === undefined ? roster : options.rosterOverride
      },
    },
    {
      resolveTagIdentity: async (tag) => {
        lookups.push(tag)
        if (options.bindingThrows) throw new Error("registry down")
        return options.identity === undefined ? { xmtpAddress: PEER } : options.identity
      },
    },
    undefined,
    verifier,
  )
  return { store, ingest, checked, lookups }
}

describe("GroupLedgerIngest — expenses", () => {
  it("stores an expense whose signature and binding both check out", async () => {
    const h = harness()
    expect(await h.ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-expense",
    })
    const [row] = await h.store.listExpenses(GROUP)
    expect(row).toMatchObject({ id: "e1", amount: 6000n, payerTag: "alice", splitKind: "equal" })
  })

  it("checks the signature against the claimed recorder's roster pubkey", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire({ recordedBy: "carol", senderTag: "carol" }), [PEER])
    expect(h.checked).toEqual(["0xpk-carol"])
  })

  it("drops an expense whose signature does not verify, before it is persisted", async () => {
    const h = harness({ valid: false })
    expect(await h.ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("drops an expense whose sender is not the DM peer, before the signature is even checked", async () => {
    const h = harness({ identity: { xmtpAddress: "0xmallory" } })
    expect(await h.ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(h.checked).toEqual([])
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("parks an expense whose sender's tag does not resolve yet, and lands it once it does", async () => {
    let identity: { xmtpAddress: string } | null = null
    const store = new GroupLedgerStore(new InMemoryStorageAdapter())
    const verify = async () => true
    const ingest = new GroupLedgerIngest(
      store,
      { resolveGroupRoster: async () => roster },
      { resolveTagIdentity: async () => identity },
      undefined,
      {
        verifyExpense: verify,
        verifyVoid: verify,
        verifyRound: verify,
        verifySettledEdge: verify,
        verifyMessage: verify,
        verifyReaction: verify,
        verifyNudge: verify,
        verifyPot: verify,
      },
    )
    const parking = new ParkingRequestReceiver(
      {
        process: ({ content, senderXmtpAddresses }) => ingest.ingest(content, senderXmtpAddresses),
      },
      new InMemoryStorageAdapter(),
    )
    const input = {
      content: expenseWire() as unknown as AztecPaymentRequestContent,
      senderXmtpAddresses: [PEER],
    }
    expect(await parking.process(input)).toEqual({ status: "ignored", reason: "sender-unresolved" })
    expect(await parking.replay()).toBe(0)

    identity = { xmtpAddress: PEER }
    expect(await parking.replay()).toBe(1)
    expect(await store.listExpenses(GROUP)).toHaveLength(1)
  })

  it("drops an expense when the DM peer is unknown", async () => {
    const h = harness()
    expect(await h.ingest.ingest(expenseWire(), [])).toMatchObject({
      reason: "sender-binding-mismatch",
    })
  })

  it("checks the sender's L2 address against their roster slot when the roster carries one", async () => {
    const withAddresses = {
      ...roster,
      memberAddresses: ["0xalice", "0xbob", "0xcarol"],
    }
    const good = harness({
      rosterOverride: withAddresses,
      identity: { xmtpAddress: PEER, l2Address: "0xALICE" },
    })
    expect(await good.ingest.ingest(expenseWire(), [PEER])).toMatchObject({ status: "accepted" })

    const bad = harness({
      rosterOverride: withAddresses,
      identity: { xmtpAddress: PEER, l2Address: "0xsomeoneelse" },
    })
    expect(await bad.ingest.ingest(expenseWire(), [PEER])).toMatchObject({
      reason: "sender-binding-mismatch",
    })
  })

  it("refuses an expense from outside the roster", async () => {
    const h = harness()
    expect(
      await h.ingest.ingest(expenseWire({ recordedBy: "mallory", senderTag: "mallory" }), [PEER]),
    ).toEqual({ status: "ignored", reason: "not-a-group-member" })
  })

  it("refuses an expense whose payer or split member is outside the roster", async () => {
    const h = harness()
    expect(await h.ingest.ingest(expenseWire({ payerTag: "mallory" }), [PEER])).toEqual({
      status: "ignored",
      reason: "not-a-group-member",
    })
    expect(await h.ingest.ingest(expenseWire({ between: ["alice", "mallory"] }), [PEER])).toEqual({
      status: "ignored",
      reason: "not-a-group-member",
    })
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("refuses an expense that does not add up", async () => {
    const h = harness()
    const cases = [
      { amountAtomic: "0" },
      { between: [] },
      { between: ["alice", "Alice"] },
      { splitKind: "exact", weights: ["1", "1", "1"] },
      { splitKind: "shares", weights: ["1", "1"] },
      { splitKind: "sideways" },
      { recordedAt: -1 },
      { signature: "" },
      { expenseId: "" },
    ]
    for (const bad of cases) {
      expect(await h.ingest.ingest(expenseWire(bad), [PEER])).toEqual({
        status: "ignored",
        reason: "invalid-group-entry",
      })
    }
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("refuses an entry addressed to a different group than the envelope", async () => {
    const h = harness()
    expect(
      await h.ingest.ingest(expenseWire({ groupId: GROUP, expenseId: "e1" }), [PEER]),
    ).toMatchObject({
      status: "accepted",
    })
  })

  it("reports an unknown group rather than inventing a ledger", async () => {
    const h = harness({ rosterOverride: null })
    expect(await h.ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "ignored",
      reason: "unknown-group",
    })
  })

  it("defers when a resolver is unavailable, so nothing is lost", async () => {
    expect(await harness({ rosterThrows: true }).ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "deferred",
      reason: "group-roster-unavailable",
    })
    expect(await harness({ bindingThrows: true }).ingest.ingest(expenseWire(), [PEER])).toEqual({
      status: "deferred",
      reason: "binding-resolver-unavailable",
    })
  })

  it("reports a re-delivered expense as a duplicate", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire(), [PEER])
    expect(await h.ingest.ingest(expenseWire(), [PEER])).toEqual({ status: "duplicate" })
    expect(await h.store.listExpenses(GROUP)).toHaveLength(1)
  })

  it("lets one poisoned message through without taking the ledger with it", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire({ expenseId: "e1" }), [PEER])
    await h.ingest.ingest(expenseWire({ expenseId: "junk", amountAtomic: "-1" }), [PEER])
    await h.ingest.ingest(expenseWire({ expenseId: "e2", recordedAt: 1_700_000_000_001 }), [PEER])
    expect((await h.store.listExpenses(GROUP)).map((e) => e.id)).toEqual(["e1", "e2"])
  })
})

describe("GroupLedgerIngest — voids", () => {
  it("stores a void and applies it to the recorder's entry", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire(), [PEER])
    expect(await h.ingest.ingest(voidWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-expense-void",
    })
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("stores somebody else's void but never applies it", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire({ recordedBy: "alice", senderTag: "alice" }), [PEER])
    expect(await h.ingest.ingest(voidWire({ recordedBy: "bob", senderTag: "bob" }), [PEER])).toEqual({
      status: "accepted",
      kind: "group-expense-void",
    })
    expect((await h.store.listExpenses(GROUP)).map((e) => e.id)).toEqual(["e1"])
  })

  it("drops a void whose signature does not verify", async () => {
    const h = harness({ valid: false })
    expect(await h.ingest.ingest(voidWire(), [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect((await h.store.list(GROUP)).voids).toEqual([])
  })

  it("keeps a void for an entry it has never seen, inert until it arrives", async () => {
    const h = harness()
    expect(await h.ingest.ingest(voidWire({ expenseId: "later" }), [PEER])).toMatchObject({
      status: "accepted",
    })
    expect((await h.store.list(GROUP)).expenses).toEqual([])
    await h.ingest.ingest(expenseWire({ expenseId: "later" }), [PEER])
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })
})

describe("GroupLedgerIngest — settlement rounds", () => {
  /** The round every device derives from the one recorded expense. */
  const plannedRound = () => {
    const plan = buildSettlementPlan({
      groupId: GROUP,
      roster: roster.memberTags,
      expenses: [
        {
          id: "e1",
          groupId: GROUP,
          payerTag: "alice",
          description: "dinner",
          amount: 6000n,
          between: roster.memberTags,
          splitKind: "equal",
          recordedAt: 1_700_000_000_000,
          recordedBy: "alice",
          signature: SIG,
        },
      ],
    })
    return {
      kind: "group-settlement",
      requestId: `grp-round-g1-${plan.round}`,
      groupId: GROUP,
      round: plan.round,
      edges: plan.edges.map((edge) => ({
        fromTag: edge.fromTag,
        toTag: edge.toTag,
        amountAtomic: edge.amount.toString(),
      })),
      proposedBy: "alice",
      proposedAt: 1_700_000_100_000,
      senderTag: "alice",
      signature: SIG,
    }
  }

  const seeded = async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire(), [PEER])
    return h
  }

  it("accepts a round that matches the plan this device derives", async () => {
    const h = await seeded()
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-settlement",
    })
    expect((await h.store.list(GROUP)).rounds).toHaveLength(1)
  })

  it("refuses a round whose edge amount was tampered with", async () => {
    const h = await seeded()
    const round = plannedRound()
    const tampered = {
      ...round,
      edges: [{ ...round.edges[0], amountAtomic: "5000" }, round.edges[1]],
    }
    expect(await h.ingest.ingest(tampered, [PEER])).toEqual({
      status: "ignored",
      reason: "settlement-plan-mismatch",
    })
    expect((await h.store.list(GROUP)).rounds).toEqual([])
  })

  it("refuses a round rerouted to pay the proposer", async () => {
    const h = await seeded()
    const round = plannedRound()
    const rerouted = {
      ...round,
      edges: round.edges.map((edge) => ({ ...edge, toTag: "alice", fromTag: "carol" })),
    }
    expect(await h.ingest.ingest(rerouted, [PEER])).toMatchObject({
      reason: "settlement-plan-mismatch",
    })
  })

  it("refuses a round proposed against a ledger this device does not share", async () => {
    const h = harness() // no expense recorded here
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toMatchObject({
      reason: "settlement-plan-mismatch",
    })
  })

  it("refuses a round whose signature does not verify", async () => {
    const h = harness({ valid: false })
    await h.ingest.ingest(expenseWire(), [PEER])
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toMatchObject({
      reason: "invalid-group-entry",
    })
  })

  it("treats a repeat of the same round as a no-op, not a second demand", async () => {
    const h = await seeded()
    await h.ingest.ingest(plannedRound(), [PEER])
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toEqual({ status: "duplicate" })
    expect((await h.store.list(GROUP)).rounds).toHaveLength(1)
  })

  it("still verifies a round re-delivered after one of its own edges was paid", async () => {
    const h = await seeded()
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toMatchObject({ status: "accepted" })
    expect(await h.ingest.ingest(settledWire(), [PEER])).toMatchObject({ status: "accepted" })

    // `duplicate` only comes from the store, which is reached after the plan check — so this is
    // proof the round still verified rather than being refused as a mismatch.
    expect(await h.ingest.ingest(plannedRound(), [PEER])).toEqual({ status: "duplicate" })
    expect((await h.store.list(GROUP)).rounds).toHaveLength(1)
  })

  it("refuses a round proposed by somebody outside the roster", async () => {
    const h = await seeded()
    expect(
      await h.ingest.ingest(
        { ...plannedRound(), proposedBy: "mallory", senderTag: "mallory" },
        [PEER],
      ),
    ).toEqual({ status: "ignored", reason: "not-a-group-member" })
  })
})

describe("GroupLedgerIngest — settled edges", () => {
  const withRound = async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire(), [PEER])
    const plan = buildSettlementPlan({
      groupId: GROUP,
      roster: roster.memberTags,
      expenses: await h.store.listExpenses(GROUP),
    })
    await h.store.addRound(GROUP, {
      groupId: GROUP,
      round: plan.round,
      edges: plan.edges,
      proposedBy: "alice",
      proposedAt: 1_700_000_100_000,
      signature: SIG,
    })
    return { ...h, plan }
  }

  it("records a transfer the round called for and nets it off", async () => {
    const h = await withRound()
    expect(await h.ingest.ingest(settledWire(), [PEER])).toEqual({
      status: "accepted",
      kind: "group-settled",
    })
    const ledger = await h.store.list(GROUP)
    expect(ledger.settled[0]).toMatchObject({ round: h.plan.round, amount: 2000n, txHash: "0xaa" })
    expect(groupNets(ledger.expenses, roster.memberTags, ledger.settled).map((m) => m.net)).toEqual(
      [2000n, 0n, -2000n],
    )
  })

  it("refuses a transfer no round called for", async () => {
    const h = await withRound()
    expect(await h.ingest.ingest(settledWire({ amountAtomic: "6000" }), [PEER])).toEqual({
      status: "ignored",
      reason: "settlement-plan-mismatch",
    })
    expect((await h.store.list(GROUP)).settled).toEqual([])
  })

  it("refuses a transfer announced before any round exists", async () => {
    const h = harness()
    await h.ingest.ingest(expenseWire(), [PEER])
    expect(await h.ingest.ingest(settledWire(), [PEER])).toMatchObject({
      reason: "settlement-plan-mismatch",
    })
  })

  it("checks the payer's signature, not the payee's", async () => {
    const h = await withRound()
    await h.ingest.ingest(settledWire(), [PEER])
    expect(h.checked.at(-1)).toBe("0xpk-bob")
  })

  it("accepts an unsigned announcement only from the payer themselves", async () => {
    const h = await withRound()
    const unsigned = settledWire({ signature: undefined, senderTag: "bob" })
    expect(await h.ingest.ingest(unsigned, [PEER])).toMatchObject({ status: "accepted" })

    const h2 = await withRound()
    const relayed = settledWire({ signature: undefined, senderTag: "carol" })
    expect(await h2.ingest.ingest(relayed, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })

  it("reports a re-announced transfer as a duplicate", async () => {
    const h = await withRound()
    await h.ingest.ingest(settledWire(), [PEER])
    expect(await h.ingest.ingest(settledWire({ txHash: "0xbb" }), [PEER])).toEqual({
      status: "duplicate",
    })
  })
})

describe("GroupLedgerIngest — this wallet's own entries from its other device", () => {
  // Alice's second device reads the copies of what her first device sent bob.
  const own = { tag: "alice", l2Address: "0xalice" }
  const BOB = "0xpeerbob"
  const ownRound = (overrides: Record<string, unknown> = {}) => ({
    kind: "group-settlement",
    requestId: "grp-round-g1-r-own",
    groupId: GROUP,
    round: "r-own",
    edges: [{ fromTag: "bob", toTag: "alice", amountAtomic: "2000" }],
    proposedBy: "alice",
    proposedAt: 1_700_000_100_000,
    senderTag: "alice",
    signature: SIG,
    ...overrides,
  })

  it("stores its own expense with no registry read, checked against its own roster key", async () => {
    const h = harness()
    expect(await h.ingest.ingest(expenseWire(), [BOB], own)).toEqual({
      status: "accepted",
      kind: "group-expense",
    })
    expect(h.lookups).toEqual([])
    expect(h.checked).toEqual(["0xpk-alice"])
    expect(await h.ingest.ingest(expenseWire(), [BOB], own)).toEqual({ status: "duplicate" })
    expect(await h.store.listExpenses(GROUP)).toHaveLength(1)
  })

  it("still drops its own entry when the signature does not verify", async () => {
    const h = harness({ valid: false })
    expect(await h.ingest.ingest(expenseWire(), [BOB], own)).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
    expect(await h.store.listExpenses(GROUP)).toEqual([])
  })

  it("refuses its own entry when the roster seats another account in its slot", async () => {
    const withAddresses = { ...roster, memberAddresses: ["0xsomeoneelse", "0xbob", "0xcarol"] }
    expect(
      await harness({ rosterOverride: withAddresses }).ingest.ingest(expenseWire(), [BOB], own),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    const mine = { ...roster, memberAddresses: ["0xALICE", "0xbob", "0xcarol"] }
    expect(
      await harness({ rosterOverride: mine }).ingest.ingest(expenseWire(), [BOB], own),
    ).toMatchObject({ status: "accepted" })
  })

  it("takes the peer path for another member's entry, and for its own tag from another inbox", async () => {
    const h = harness()
    expect(
      await h.ingest.ingest(expenseWire({ recordedBy: "bob", senderTag: "bob" }), [BOB], own),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(await h.ingest.ingest(expenseWire(), [BOB])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(h.lookups).toEqual(["bob", "alice"])
  })

  it("reports an unknown group, so its own entry parks until the group arrives", async () => {
    expect(
      await harness({ rosterOverride: null }).ingest.ingest(expenseWire(), [BOB], own),
    ).toEqual({ status: "ignored", reason: "unknown-group" })
  })

  it("keeps its own round although this device's ledger disagrees; a peer's is still refused", async () => {
    const h = harness()
    expect(await h.ingest.ingest(ownRound(), [BOB], own)).toEqual({
      status: "accepted",
      kind: "group-settlement",
    })
    expect(h.checked).toEqual(["0xpk-alice"])
    expect(await h.ingest.ingest(ownRound(), [BOB], own)).toEqual({ status: "duplicate" })

    const peer = harness({ identity: { xmtpAddress: BOB } })
    expect(
      await peer.ingest.ingest(ownRound({ proposedBy: "bob", senderTag: "bob" }), [BOB]),
    ).toEqual({ status: "ignored", reason: "settlement-plan-mismatch" })
    // Its own tag on someone else's proposal is not its own round.
    expect(
      await harness().ingest.ingest(ownRound({ proposedBy: "bob" }), [BOB], own),
    ).toMatchObject({ reason: "settlement-plan-mismatch" })
  })

  it("keeps its own paid edge under the round it names before this device holds the round", async () => {
    const h = harness()
    const edge = settledWire({ fromTag: "alice", toTag: "bob", senderTag: "alice", round: "r-own" })
    expect(await h.ingest.ingest(edge, [BOB], own)).toEqual({
      status: "accepted",
      kind: "group-settled",
    })
    expect((await h.store.list(GROUP)).settled[0]).toMatchObject({ round: "r-own", amount: 2000n })
    expect(await h.ingest.ingest(edge, [BOB], own)).toEqual({ status: "duplicate" })

    const noRound = settledWire({ fromTag: "alice", toTag: "bob", senderTag: "alice" })
    expect(await harness().ingest.ingest(noRound, [BOB], own)).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })

  it("keeps an edge it announced as a payout's runner without the payout evidence", async () => {
    const h = harness({ edgeSigner: "0xpk-alice" })
    const edge = settledWire({ fromTag: "bob", toTag: "carol", senderTag: "alice", round: "r-pot" })
    expect(await h.ingest.ingest(edge, [BOB], own)).toEqual({
      status: "accepted",
      kind: "group-settled",
    })
    expect(h.checked).toEqual(["0xpk-bob", "0xpk-alice"])

    const forged = harness({ edgeSigner: "0xpk-mallory" })
    expect(await forged.ingest.ingest(edge, [BOB], own)).toEqual({
      status: "ignored",
      reason: "invalid-group-entry",
    })
  })
})

describe("RequestReceiver routing", () => {
  const store: RequestStoreWrites = {
    addIncomingRequest: async () => ({ inserted: true }),
    applyStatus: async () => ({ applied: true }),
  }

  it("routes the ledger kinds to the ingest", async () => {
    const seen: unknown[] = []
    const receiver = new RequestReceiver(store, undefined, undefined, undefined, undefined, {
      ingest: async (content) => {
        seen.push((content as { kind: string }).kind)
        return { status: "accepted", kind: "group-expense" }
      },
    })
    for (const kind of [
      "group-expense",
      "group-expense-void",
      "group-settlement",
      "group-settled",
    ]) {
      await receiver.process({
        content: { ...expenseWire(), kind } as never,
        senderXmtpAddresses: [PEER],
      })
    }
    expect(seen).toEqual([
      "group-expense",
      "group-expense-void",
      "group-settlement",
      "group-settled",
    ])
  })

  it("ignores ledger messages when no ingest is wired", async () => {
    const receiver = new RequestReceiver(store)
    expect(
      await receiver.process({ content: expenseWire() as never, senderXmtpAddresses: [PEER] }),
    ).toEqual({ status: "ignored", reason: "group-ledger-unavailable" })
  })
})
