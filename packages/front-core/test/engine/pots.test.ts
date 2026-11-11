// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { PotProposalState, PotState } from "@obsidion/sdk"
import {
  completesApprovals,
  createPots,
  encodeRecord,
  loadRecords,
  memoryBackend,
  openDatabase,
  potSummary,
  potTransition,
  type PotEvent,
  type PotRecord,
} from "../../src/index.js"

const NS = "obsidion.acct."
const ADDRESS = `0x${"0a".repeat(32)}`
const ALICE = AztecAddress.fromStringUnsafe(`0x0${"a1".repeat(31)}a`)
const BOB = AztecAddress.fromStringUnsafe(`0x0${"b0".repeat(31)}b`)
const CAROL = AztecAddress.fromStringUnsafe(`0x0${"c0".repeat(31)}c`)

const record = (over: Partial<PotRecord> = {}): PotRecord => ({
  address: ADDRESS,
  secret: `0x${"01".repeat(32)}`,
  classId: `0x${"02".repeat(32)}`,
  chainId: 11155111,
  rollupVersion: 7,
  name: "Ski trip",
  invite: `0x${"03".repeat(32)}`,
  addedAt: 1_000,
  ...over,
})

const potsOver = (entries = new Map<string, string>()) =>
  createPots({ db: openDatabase(memoryBackend(entries)).scoped(NS) })

describe("pot transition", () => {
  const hidden = record({ hiddenAt: 2_000 })
  const other = record({ secret: `0x${"09".repeat(32)}`, name: "Other" })
  const fresh = `0x${"04".repeat(32)}`
  const created = record({ invites: [`0x${"05".repeat(32)}`] })
  it.each<[string, PotRecord | null, PotEvent, PotRecord | null]>([
    ["adds a new pot", null, { type: "added", record: record() }, record()],
    ["keeps the keys a pot already has", record(), { type: "added", record: other }, null],
    ["shows a hidden pot added again", hidden, { type: "added", record: other }, record()],
    [
      "takes a later link's invite in place of one that may be taken",
      record(),
      { type: "invited", invite: fresh },
      record({ invite: fresh }),
    ],
    ["keeps the creator's own invite", created, { type: "invited", invite: fresh }, null],
    ["takes no invite for a pot it lacks", null, { type: "invited", invite: fresh }, null],
    ["hides a pot", record(), { type: "hidden", at: 2_000 }, hidden],
    ["hides a pot once", hidden, { type: "hidden", at: 3_000 }, null],
    ["hides no pot it lacks", null, { type: "hidden", at: 3_000 }, null],
  ])("%s", (_, current, event, next) => {
    expect(potTransition(current, event)).toEqual(next)
  })
})

describe("pots store", () => {
  it("keeps a pot across opens, keyed by its lowercase address", async () => {
    const entries = new Map<string, string>()
    await potsOver(entries).apply(ADDRESS.toUpperCase().replace("0X", "0x"), {
      type: "added",
      record: record(),
    })
    expect(await loadRecords(potsOver(entries).view)).toEqual([record()])
  })

  it("fails the open on a pot that does not read, keeping its bytes", async () => {
    const raw = encodeRecord({ ...record(), secret: "lost" })
    const entries = new Map([[`${NS}acct/pots/${ADDRESS}`, raw]])
    const pots = potsOver(entries)

    await expect(pots.apply(ADDRESS, { type: "hidden", at: 1 })).rejects.toThrow()
    expect(pots.view.get().failed).toBe(true)
    expect(entries.get(`${NS}acct/pots/${ADDRESS}`)).toBe(raw)
  })
})

describe("pot summary", () => {
  const proposal = (over: Partial<PotProposalState> = {}): PotProposalState => ({
    hash: new Fr(1n),
    proposer: ALICE,
    salt: new Fr(2n),
    validUntil: 2_000n,
    recipient: BOB,
    amount: 4n,
    label: "",
    approvers: [ALICE],
    executed: false,
    live: true,
    ...over,
  })
  const state = (over: Partial<PotState> = {}): PotState => ({
    config: {
      token: AztecAddress.fromStringUnsafe(`0x0${"70".repeat(31)}7`),
      transferCap: 100n,
      minContribution: 1n,
      threshold: 2,
      maxMembers: 3,
      expiresAt: 5_000n,
    },
    invitees: [new Fr(10n), new Fr(11n), new Fr(12n)],
    members: [
      { invitee: new Fr(10n), account: ALICE, shares: 7n },
      { invitee: new Fr(11n), account: BOB, shares: 3n },
    ],
    paid: 4n,
    refunded: [],
    proposals: [],
    anchorBlock: 9,
    anchorTime: 1_000n,
    ...over,
  })

  it("holds what members paid in less what ran, and lists the proposals that can still run", () => {
    const ran = proposal({ hash: new Fr(3n), executed: true, live: false })
    const lapsed = proposal({ hash: new Fr(4n), validUntil: 900n, live: false })
    const live = proposal({ hash: new Fr(5n) })
    const summary = potSummary(state({ proposals: [ran, lapsed, live] }), BOB.toString())

    expect(summary.phase).toBe("open")
    expect(summary.balance).toBe(6n)
    expect(summary.me?.shares).toBe(3n)
    expect(summary.pending).toEqual([live])
    expect(summary.paidOut).toEqual([ran])
    expect(summary.refund).toBeUndefined()
  })

  it.each([
    // 3 of 10 shares, of the 6 left.
    ["expired", state({ anchorTime: 5_000n }), 6n, 1n],
    // The same share of what close_down counted, after Alice's refund of 4.
    [
      "closed",
      state({
        anchorTime: 5_000n,
        refunds: { shares: 10n, balance: 6n },
        refunded: [{ account: ALICE, shares: 7n, amount: 4n }],
        members: [
          { invitee: new Fr(10n), account: ALICE, shares: 0n },
          { invitee: new Fr(11n), account: BOB, shares: 3n },
        ],
      }),
      2n,
      1n,
    ],
  ])("refunds a member their part once %s", (phase, pot, balance, refund) => {
    const summary = potSummary(pot, BOB.toString())
    expect(summary.phase).toBe(phase)
    expect(summary.balance).toBe(balance)
    expect(summary.refund).toBe(refund)
    expect(summary.pending).toEqual([])
  })

  it("holds nothing, and refunds nothing, once runs paid out more than the shares", () => {
    const summary = potSummary(state({ anchorTime: 5_000n, paid: 12n }), BOB.toString())
    expect(summary.balance).toBe(0n)
    expect(summary.refund).toBe(0n)
  })

  it("owes no refund to an account that is not a member", () => {
    expect(potSummary(state({ anchorTime: 5_000n }), `0x${"ee".repeat(32)}`).refund).toBeUndefined()
  })

  it.each([
    ["the one approval left", [ALICE], BOB, 2, true],
    ["an approval of one who approved", [ALICE], ALICE, 2, false],
    ["one of two approvals left", [ALICE], BOB, 3, false],
    ["an approval past the threshold", [ALICE, BOB], CAROL, 2, false],
  ])("counts %s as completing the approvals", (_, approvers, account, threshold, completes) => {
    expect(completesApprovals(proposal({ approvers }), account.toString(), threshold)).toBe(
      completes,
    )
  })
})
