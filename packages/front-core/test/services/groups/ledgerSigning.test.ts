// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Buffer as PolyfillBuffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { derivePotSigningPubkey, encodePotPubkey } from "@obsidion/sdk"
import {
  buildSettlementPlan,
  canonicalExpenseHash,
  canonicalSettledEdgeHash,
  canonicalVoidHash,
  signExpense,
  signSettledEdge,
  signSettlementRound,
  signVoid,
  verifyExpenseSignature,
  verifySettledEdgeSignature,
  verifySettlementRoundSignature,
  verifyVoidSignature,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupSettledEdge,
  type GroupSettlementRound,
} from "../../../src/index.js"

/**
 * The sdk builds its canonical message with the `buffer` package while `@aztec/foundation` checks
 * `Buffer.isBuffer` against the global one. The wallet installs the polyfill AS the global, so the
 * two are one class there; only this test runner leaves Node's built-in in place. Line them up for
 * the duration of this file so the hashing under test is the hashing that ships.
 */
const nodeBuffer = globalThis.Buffer
beforeAll(() => {
  globalThis.Buffer = PolyfillBuffer as unknown as typeof globalThis.Buffer
})
afterAll(() => {
  globalThis.Buffer = nodeBuffer
})

const ALICE = new Fr(111n)
const MALLORY = new Fr(222n)

const pubkeyOf = async (secret: Fr) => encodePotPubkey(await derivePotSigningPubkey(secret))

const unsignedExpense = (overrides: Partial<GroupExpense> = {}) => ({
  id: "e1",
  groupId: "g1",
  payerTag: "alice",
  description: "dinner",
  amount: 6000n,
  between: ["alice", "bob", "carol"],
  splitKind: "equal" as const,
  recordedAt: 1_700_000_000_000,
  recordedBy: "alice",
  ...overrides,
})

describe("expense signatures", () => {
  it("verifies against the recorder's own key", async () => {
    const draft = unsignedExpense()
    const expense: GroupExpense = { ...draft, signature: await signExpense(ALICE, draft) }
    expect(await verifyExpenseSignature(expense, await pubkeyOf(ALICE))).toBe(true)
  })

  it("does not verify against anybody else's key", async () => {
    const draft = unsignedExpense()
    const expense: GroupExpense = { ...draft, signature: await signExpense(ALICE, draft) }
    expect(await verifyExpenseSignature(expense, await pubkeyOf(MALLORY))).toBe(false)
  })

  it("breaks when any signed field is altered", async () => {
    const draft = unsignedExpense()
    const signature = await signExpense(ALICE, draft)
    const pubkey = await pubkeyOf(ALICE)
    const tampered: Partial<GroupExpense>[] = [
      { amount: 6001n },
      { payerTag: "bob" },
      { description: "drinks" },
      { between: ["alice", "bob"] },
      { splitKind: "shares", weights: [1n, 1n, 1n] },
      { recordedAt: 1_700_000_000_001 },
      { recordedBy: "bob" },
      { id: "e2" },
    ]
    for (const change of tampered) {
      const edited = { ...draft, ...change, signature } as GroupExpense
      expect(await verifyExpenseSignature(edited, pubkey)).toBe(false)
    }
  })

  it("cannot be replayed into another group", async () => {
    const draft = unsignedExpense()
    const signature = await signExpense(ALICE, draft)
    const lifted: GroupExpense = { ...draft, groupId: "g2", signature }
    expect(await verifyExpenseSignature(lifted, await pubkeyOf(ALICE))).toBe(false)
  })

  it("hashes the same entry to the same field however its fields are ordered", () => {
    const forwards = unsignedExpense()
    const shuffled = {
      recordedBy: forwards.recordedBy,
      recordedAt: forwards.recordedAt,
      splitKind: forwards.splitKind,
      between: forwards.between,
      amount: forwards.amount,
      description: forwards.description,
      payerTag: forwards.payerTag,
      groupId: forwards.groupId,
      id: forwards.id,
    }
    expect(canonicalExpenseHash(shuffled)).toBe(canonicalExpenseHash(forwards))
  })

  it("gives each entry kind its own message, so no signature carries across", async () => {
    const expenseHash = canonicalExpenseHash(unsignedExpense())
    const voidHash = canonicalVoidHash({ groupId: "g1", expenseId: "e1", recordedBy: "alice" })
    const settledHash = canonicalSettledEdgeHash({
      groupId: "g1",
      fromTag: "bob",
      toTag: "alice",
      amount: 2000n,
      txHash: "0xaa",
    })
    expect(new Set([expenseHash, voidHash, settledHash]).size).toBe(3)
  })

  it("returns false rather than throwing on a malformed signature or key", async () => {
    const expense = { ...unsignedExpense(), signature: "not-a-signature" } as GroupExpense
    expect(await verifyExpenseSignature(expense, await pubkeyOf(ALICE))).toBe(false)
    const draft = unsignedExpense()
    const signed: GroupExpense = { ...draft, signature: await signExpense(ALICE, draft) }
    expect(await verifyExpenseSignature(signed, "0xnope")).toBe(false)
  })
})

describe("void signatures", () => {
  it("verifies against the recorder's key and breaks on any edit", async () => {
    const draft = { groupId: "g1", expenseId: "e1", recordedBy: "alice" }
    const entry: GroupExpenseVoid = { ...draft, signature: await signVoid(ALICE, draft) }
    expect(await verifyVoidSignature(entry, await pubkeyOf(ALICE))).toBe(true)
    expect(await verifyVoidSignature(entry, await pubkeyOf(MALLORY))).toBe(false)
    expect(await verifyVoidSignature({ ...entry, expenseId: "e2" }, await pubkeyOf(ALICE))).toBe(
      false,
    )
    expect(await verifyVoidSignature({ ...entry, groupId: "g2" }, await pubkeyOf(ALICE))).toBe(
      false,
    )
  })

  it("ignores the local timestamp, which is outside the signature", async () => {
    const draft = { groupId: "g1", expenseId: "e1", recordedBy: "alice" }
    const entry: GroupExpenseVoid = { ...draft, signature: await signVoid(ALICE, draft) }
    expect(await verifyVoidSignature({ ...entry, voidedAt: 999 }, await pubkeyOf(ALICE))).toBe(true)
  })
})

describe("settled-edge signatures", () => {
  it("verifies against the payer's key and breaks on any edit", async () => {
    const draft = {
      groupId: "g1",
      fromTag: "bob",
      toTag: "alice",
      amount: 2000n,
      txHash: "0xAA",
    }
    const edge: GroupSettledEdge = { ...draft, signature: await signSettledEdge(ALICE, draft) }
    expect(await verifySettledEdgeSignature(edge, await pubkeyOf(ALICE))).toBe(true)
    expect(await verifySettledEdgeSignature({ ...edge, amount: 1n }, await pubkeyOf(ALICE))).toBe(
      false,
    )
    expect(
      await verifySettledEdgeSignature({ ...edge, txHash: "0xbb" }, await pubkeyOf(ALICE)),
    ).toBe(false)
  })

  it("treats an unsigned edge as unverified rather than throwing", async () => {
    const edge: GroupSettledEdge = {
      groupId: "g1",
      fromTag: "bob",
      toTag: "alice",
      amount: 2000n,
      txHash: "0xaa",
    }
    expect(await verifySettledEdgeSignature(edge, await pubkeyOf(ALICE))).toBe(false)
  })

  it("ignores the round and the local timestamp, which sit outside the signature", async () => {
    const draft = { groupId: "g1", fromTag: "bob", toTag: "alice", amount: 2000n, txHash: "0xaa" }
    const edge: GroupSettledEdge = { ...draft, signature: await signSettledEdge(ALICE, draft) }
    expect(
      await verifySettledEdgeSignature(
        { ...edge, round: "0xr9", settledAt: 12 },
        await pubkeyOf(ALICE),
      ),
    ).toBe(true)
  })
})

describe("settlement-round signatures", () => {
  const plan = buildSettlementPlan({
    groupId: "g1",
    roster: ["alice", "bob", "carol"],
    expenses: [{ ...unsignedExpense(), signature: "0x" + "ab".repeat(64) }],
  })
  const draft = {
    groupId: "g1",
    round: plan.round,
    edges: plan.edges,
    proposedBy: "alice",
    proposedAt: 1_700_000_100_000,
  }

  it("verifies against the proposer's key", async () => {
    const round: GroupSettlementRound = {
      ...draft,
      signature: await signSettlementRound(ALICE, draft),
    }
    expect(await verifySettlementRoundSignature(round, await pubkeyOf(ALICE))).toBe(true)
    expect(await verifySettlementRoundSignature(round, await pubkeyOf(MALLORY))).toBe(false)
  })

  it("breaks when an edge amount, direction, or the round id is altered", async () => {
    const signature = await signSettlementRound(ALICE, draft)
    const pubkey = await pubkeyOf(ALICE)
    const edits: Partial<GroupSettlementRound>[] = [
      { edges: [{ ...draft.edges[0], amount: 1n }, draft.edges[1]] },
      { edges: [{ ...draft.edges[0], toTag: "bob" }, draft.edges[1]] },
      { edges: [...draft.edges].reverse() },
      { round: "0xdeadbeefdeadbeef" },
      { proposedBy: "bob" },
    ]
    for (const change of edits) {
      expect(await verifySettlementRoundSignature({ ...draft, ...change, signature }, pubkey)).toBe(
        false,
      )
    }
  })
})
