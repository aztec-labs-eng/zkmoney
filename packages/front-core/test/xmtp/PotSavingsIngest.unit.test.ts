import { describe, expect, it } from "vitest"
import {
  buildPotJoin,
  buildPotPaid,
  buildPotPayoutTicket,
  type AztecPotJoinContent,
  type AztecPotPaidContent,
  type AztecPotPayoutTicketContent,
} from "@obsidion/sdk"
import { PotSavingsIngest } from "../../src/xmtp/PotSavingsIngest"
import { PotJoinIngest } from "../../src/xmtp/PotJoinIngest"
import { PotJoinStore } from "../../src/core/storages/PotJoinStore"
import { PotTicketStore } from "../../src/core/storages/PotTicketStore"
import type { PotRoster } from "../../src/xmtp/PotSignatureIngest"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const POT = "0x" + "11".repeat(32)
const PEER = "0xpeerbob"
const MEMBERS = ["0x" + "a0".repeat(32), "0x" + "b0".repeat(32)]
const NOW = 1_800_000_000
const roster: PotRoster = {
  memberAddresses: MEMBERS,
  signerPubkeys: ["0x" + "a1".repeat(64), "0x" + "b1".repeat(64)],
}
const ticket = (validUntil: number, sig = "ab") => ({
  l1Executor: "0x" + "ab".repeat(20),
  factory: "0x" + "cd".repeat(20),
  escrowArgs: {
    route: 1 as const,
    recipientCommitment: "0x" + "01".repeat(32),
    recoveryCommitment: "0x" + "02".repeat(32),
    relayerTip: "5",
    nonce: "0x" + "03".repeat(32),
  },
  releaseTip: "7",
  userPayloadHash: "0x" + "55".repeat(32),
  minOut: "100",
  validUntil,
  signature: "0x" + sig.repeat(64),
})
const ticketMessage = (validUntil: number, sig?: string) =>
  buildPotPayoutTicket({
    potAddress: POT,
    networkId: "aztec-sandbox",
    memberIndex: 1,
    senderTag: "bob",
    ticket: ticket(validUntil, sig),
  }) as AztecPotPayoutTicketContent

function harness(verify: () => Promise<boolean> = async () => true) {
  const tickets = new PotTicketStore(new InMemoryStorageAdapter())
  const paid: AztecPotPaidContent[] = []
  const lookups: string[] = []
  const ingest = new PotSavingsIngest(
    tickets,
    { resolvePotRoster: async (address) => (address === POT ? roster : null) },
    { verify },
    {
      resolveTagIdentity: async (tag) => (
        lookups.push(tag), { xmtpAddress: PEER, l2Address: MEMBERS[1] }
      ),
    },
    {
      paid: async (c) => (paid.push(c), true),
    },
    undefined,
    () => NOW,
  )
  return { tickets, ingest, paid, lookups }
}

const potPaid = (senderTag = "bob") =>
  buildPotPaid({
    networkId: "aztec-sandbox",
    portal: "0x" + "66".repeat(20),
    escrow: "0x" + "77".repeat(20),
    nonce: "0x" + "03".repeat(32),
    salt: "0x" + "08".repeat(32),
    recoverySalt: "0x" + "09".repeat(32),
    amountAtomic: 5n,
    senderTag,
  }) as AztecPotPaidContent

describe("PotSavingsIngest", () => {
  it("keeps a verified ticket for its slot, newest first, and drops expired ones", async () => {
    const { tickets, ingest } = harness()
    const older = ticketMessage(NOW + 100, "aa")
    const newer = ticketMessage(NOW + 200, "bb")
    expect(await ingest.ingest(older, [PEER])).toEqual({
      status: "accepted",
      kind: "pot-payout-ticket",
    })
    expect(await ingest.ingest(older, [PEER])).toEqual({ status: "duplicate" })
    await ingest.ingest(newer, [PEER])
    const rows = await tickets.list(POT, NOW, 1)
    expect(rows.map((r) => r.ticket.validUntil)).toEqual([NOW + 200, NOW + 100])
    expect(await tickets.list(POT, NOW + 150)).toHaveLength(1)
    expect(await ingest.ingest(ticketMessage(NOW - 1, "cc"), [PEER])).toEqual({
      status: "duplicate",
    })
  })

  it("refuses a ticket from the wrong peer, an unknown pot or a bad signature", async () => {
    const message = ticketMessage(NOW + 100)
    expect(await harness().ingest.ingest(message, ["0xelse"])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(
      await harness().ingest.ingest({ ...message, potAddress: "0x" + "99".repeat(32) }, [PEER]),
    ).toEqual({ status: "ignored", reason: "unknown-pot" })
    expect(await harness(async () => false).ingest.ingest(message, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-pot-savings",
    })
  })

  it("hands on an outsider's payout", async () => {
    const { ingest, paid } = harness()
    const payout = buildPotPaid({
      networkId: "aztec-sandbox",
      portal: "0x" + "66".repeat(20),
      escrow: "0x" + "77".repeat(20),
      nonce: "0x" + "03".repeat(32),
      salt: "0x" + "08".repeat(32),
      recoverySalt: "0x" + "09".repeat(32),
      amountAtomic: 5n,
      senderTag: "bob",
    }) as AztecPotPaidContent
    expect(await ingest.ingest(payout, [PEER])).toEqual({ status: "accepted", kind: "pot-paid" })
    expect(paid).toHaveLength(1)
  })

  it("keeps a join's verified ticket, and a pot that saves opens only with every slot's ticket", async () => {
    const store = new PotJoinStore(new InMemoryStorageAdapter())
    const join = new PotJoinIngest(
      store,
      { resolvePotRoster: async () => roster },
      { verify: async () => true, verifyTicket: async () => true },
      { resolveTagIdentity: async () => ({ xmtpAddress: PEER, l2Address: MEMBERS[1] }) },
    )
    const content = buildPotJoin({
      potAddress: POT,
      networkId: "aztec-sandbox",
      memberIndex: 1,
      member: MEMBERS[1]!,
      l1Account: "0x" + "be".repeat(20),
      senderTag: "bob",
      signature: "0x" + "ab".repeat(64),
      payoutTicket: ticket(NOW + 100),
    }) as AztecPotJoinContent
    await join.ingest(content, [PEER])
    const [row] = await store.list(POT)
    expect(row?.payoutTicket?.validUntil).toBe(NOW + 100)
    await store.addIfAbsent(POT, {
      ...row!,
      memberIndex: 0,
      member: MEMBERS[0]!,
      payoutTicket: undefined,
    })
    expect(await store.complete(POT, 2)).toBe(true)
    expect(await store.complete(POT, 2, { tickets: true })).toBe(false)
  })

  it("counts a join whose ticket expired, and lets a ticketless row take one later", async () => {
    const store = new PotJoinStore(new InMemoryStorageAdapter())
    const checked: (boolean | undefined)[] = []
    const join = new PotJoinIngest(
      store,
      { resolvePotRoster: async () => roster },
      {
        verify: async () => true,
        verifyTicket: async ({ ticket: t, anyExpiry }) => (
          checked.push(anyExpiry), anyExpiry === true || t.validUntil > NOW
        ),
      },
      { resolveTagIdentity: async () => ({ xmtpAddress: PEER, l2Address: MEMBERS[1] }) },
    )
    const joinWith = (payoutTicket?: ReturnType<typeof ticket>) =>
      buildPotJoin({
        potAddress: POT,
        networkId: "aztec-sandbox",
        memberIndex: 1,
        member: MEMBERS[1]!,
        l1Account: "0x" + "be".repeat(20),
        senderTag: "bob",
        signature: "0x" + "ab".repeat(64),
        ...(payoutTicket && { payoutTicket }),
      }) as AztecPotJoinContent
    await join.ingest(joinWith(), [PEER])
    expect((await store.list(POT))[0]?.payoutTicket).toBeUndefined()
    await join.ingest(joinWith(ticket(NOW - 100)), [PEER])
    expect(checked).toEqual([true])
    expect((await store.list(POT))[0]?.payoutTicket?.validUntil).toBe(NOW - 100)
    // A row that has a ticket keeps it.
    await join.ingest(joinWith(ticket(NOW + 100)), [PEER])
    expect((await store.list(POT))[0]?.payoutTicket?.validUntil).toBe(NOW - 100)
  })
})

describe("PotSavingsIngest — this wallet's own messages from its other device", () => {
  const own = { tag: "bob", l2Address: MEMBERS[1]! }
  const ALICE_PEER = "0xpeeralice"

  it("stores its own ticket as mine with no registry read; a repeat is a duplicate", async () => {
    const { tickets, ingest, lookups } = harness()
    const message = ticketMessage(NOW + 100)
    expect(await ingest.ingest(message, [ALICE_PEER], own)).toEqual({
      status: "accepted",
      kind: "pot-payout-ticket",
    })
    expect(lookups).toEqual([])
    const [row] = await tickets.list(POT, NOW, 1)
    expect(row).toMatchObject({ memberIndex: 1, mine: true })
    expect(row!.senderTag).toBeUndefined()
    expect(await ingest.ingest(message, [ALICE_PEER], own)).toEqual({ status: "duplicate" })
  })

  it("refuses its own ticket for another slot, or one that does not verify", async () => {
    const message = ticketMessage(NOW + 100)
    expect(
      await harness().ingest.ingest(message, [ALICE_PEER], { tag: "bob", l2Address: MEMBERS[0]! }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(await harness(async () => false).ingest.ingest(message, [ALICE_PEER], own)).toEqual({
      status: "ignored",
      reason: "invalid-pot-savings",
    })
  })

  it("ignores its own pot-paid: that money went to someone else", async () => {
    const { ingest, paid, lookups } = harness()
    expect(await ingest.ingest(potPaid(), [ALICE_PEER], own)).toEqual({
      status: "ignored",
      reason: "own-message",
    })
    expect(paid).toEqual([])
    expect(lookups).toEqual([])
  })

  it("still hands on a peer's pot-paid", async () => {
    const { ingest, paid } = harness()
    expect(
      await ingest.ingest(potPaid(), [PEER], { tag: "alice", l2Address: MEMBERS[0]! }),
    ).toEqual({ status: "accepted", kind: "pot-paid" })
    expect(paid).toHaveLength(1)
  })
})
