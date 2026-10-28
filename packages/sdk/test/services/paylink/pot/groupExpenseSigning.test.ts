import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { Buffer } from "buffer"
// The npm polyfill, imported by path so it resolves to the package rather than the Node builtin.
// It is a genuinely different class from the global Buffer, which is the whole point below.
import { Buffer as PolyfillBuffer } from "buffer/index.js"
import {
  canonicalGroupExpenseHash,
  canonicalGroupExpenseVoidHash,
  canonicalGroupSettlementHash,
  canonicalGroupSettlementRoundHash,
  derivePotSigningPubkey,
  encodePotPubkey,
  signGroupExpense,
  signGroupExpenseVoid,
  signGroupSettlement,
  signGroupSettlementRound,
  verifyGroupExpense,
  verifyGroupExpenseVoid,
  verifyGroupSettlement,
  verifyGroupSettlementRound,
  type GroupExpenseSigningInput,
  type GroupSettlementRoundSigningInput,
} from "../../../../src/services/paylink/pot/potSigning.js"

// pnpm test src/services/paylink/groupExpenseSigning.test.ts

const expense: GroupExpenseSigningInput = {
  groupId: "grp-ski-trip",
  id: "exp-1",
  payerTag: "alice",
  description: "Dinner at the lodge",
  amount: 6000n,
  between: ["alice", "bob", "carol"],
  splitKind: "shares",
  weights: [2n, 1n, 1n],
  recordedAt: 1_756_000_000_000,
  recordedBy: "alice",
}

/** The layout front-core recomputes: `u32be(len) || utf8` per element, domain first. */
function prefixed(parts: string[]): Buffer {
  return Buffer.concat(
    parts.map((part) => {
      const bytes = Buffer.from(part, "utf8")
      const len = Buffer.alloc(4)
      len.writeUInt32BE(bytes.length, 0)
      return Buffer.concat([len, bytes])
    }),
  )
}

describe("canonical group ledger hashes", () => {
  it("matches the pinned byte layout for an expense", () => {
    const expected = sha256ToField([
      prefixed([
        "obsidion/group-expense:1",
        "grp-ski-trip",
        "exp-1",
        "alice",
        "Dinner at the lodge",
        "6000",
        "shares",
        "3",
        "alice",
        "bob",
        "carol",
        "3",
        "2",
        "1",
        "1",
        "1756000000000",
        "alice",
      ]),
    ])
    expect(canonicalGroupExpenseHash(expense)).toBe(expected.toString())
    expect(canonicalGroupExpenseHash(expense)).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("matches the pinned byte layout for a void and a settlement", () => {
    const voidHash = sha256ToField([
      prefixed(["obsidion/group-expense-void:1", "grp-ski-trip", "exp-1", "alice"]),
    ])
    expect(
      canonicalGroupExpenseVoidHash({ groupId: "grp-ski-trip", id: "exp-1", recordedBy: "alice" }),
    ).toBe(voidHash.toString())
    const tx = `0x${"cd".repeat(32)}`
    const settleHash = sha256ToField([
      prefixed(["obsidion/group-settled:1", "grp-ski-trip", "bob", "alice", "1500", tx]),
    ])
    expect(
      canonicalGroupSettlementHash({
        groupId: "grp-ski-trip",
        fromTag: "bob",
        toTag: "alice",
        amount: 1500n,
        txHash: tx.toUpperCase().replace("0X", "0x"),
      }),
    ).toBe(settleHash.toString())
  })

  it("is stable across amount encodings and independent of object field order", () => {
    const reordered = {
      recordedBy: expense.recordedBy,
      recordedAt: expense.recordedAt,
      weights: ["2", "1", "1"],
      splitKind: expense.splitKind,
      between: expense.between,
      amount: "6000",
      description: expense.description,
      payerTag: expense.payerTag,
      id: expense.id,
      groupId: expense.groupId,
    } satisfies GroupExpenseSigningInput
    expect(canonicalGroupExpenseHash(reordered)).toBe(canonicalGroupExpenseHash(expense))
  })

  it("separates fields that a naive concatenation would merge", () => {
    const a = canonicalGroupExpenseHash({ ...expense, payerTag: "ali", description: "ce" })
    const b = canonicalGroupExpenseHash({ ...expense, payerTag: "alice", description: "" })
    expect(a).not.toBe(b)
  })

  it("changes for every field of the entry", async () => {
    const base = canonicalGroupExpenseHash(expense)
    const variants: GroupExpenseSigningInput[] = [
      { ...expense, groupId: "grp-other" },
      { ...expense, id: "exp-2" },
      { ...expense, payerTag: "bob" },
      { ...expense, description: "Lunch" },
      { ...expense, amount: 6001n },
      { ...expense, between: ["alice", "bob", "dave"] },
      { ...expense, splitKind: "exact", weights: [3000n, 2000n, 1000n] },
      { ...expense, weights: [3n, 1n, 1n] },
      { ...expense, recordedAt: expense.recordedAt + 1 },
      { ...expense, recordedBy: "bob" },
    ]
    for (const variant of variants) expect(canonicalGroupExpenseHash(variant)).not.toBe(base)
  })
})

describe("group expense signatures", () => {
  it("signs and verifies with the per-account pot-signing key", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const { signature, expenseHash } = await signGroupExpense({ masterSecret: master, expense })
    expect(signature).toMatch(/^0x[0-9a-f]{128}$/)
    expect(expenseHash).toBe(canonicalGroupExpenseHash(expense))
    expect(await verifyGroupExpense({ pubkey, expense, signature })).toBe(true)
    expect(await verifyGroupExpense({ pubkey: encodePotPubkey(pubkey), expense, signature })).toBe(
      true,
    )
  })

  it("rejects a cross-group replay: the groupId is inside the signed hash", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const { signature } = await signGroupExpense({ masterSecret: master, expense })
    const lifted = { ...expense, groupId: "grp-other-trip" }
    expect(await verifyGroupExpense({ pubkey, expense: lifted, signature })).toBe(false)
  })

  it("rejects a tampered amount, split, recorder, or key, and never throws", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const { signature } = await signGroupExpense({ masterSecret: master, expense })
    const bad = async (over: Partial<GroupExpenseSigningInput>) =>
      verifyGroupExpense({ pubkey, expense: { ...expense, ...over }, signature })
    expect(await bad({ amount: 6001n })).toBe(false)
    expect(await bad({ weights: [1n, 1n, 1n] })).toBe(false)
    expect(await bad({ between: ["alice", "bob", "dave"] })).toBe(false)
    expect(await bad({ recordedBy: "bob" })).toBe(false)
    expect(await bad({ id: "exp-2" })).toBe(false)
    expect(
      await verifyGroupExpense({
        pubkey: await derivePotSigningPubkey(Fr.random()),
        expense,
        signature,
      }),
    ).toBe(false)
    expect(await verifyGroupExpense({ pubkey, expense, signature: "0xnot-hex" })).toBe(false)
    expect(await verifyGroupExpense({ pubkey: "0x00", expense, signature })).toBe(false)
    expect(
      await verifyGroupExpense({
        pubkey,
        expense: { ...expense, amount: "not a number" },
        signature,
      }),
    ).toBe(false)
  })

  it("signs voids and settlements under their own domains", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const retraction = { groupId: expense.groupId, id: expense.id, recordedBy: "alice" }
    const { signature: voidSig, voidHash } = await signGroupExpenseVoid({
      masterSecret: master,
      void: retraction,
    })
    expect(voidHash).toBe(canonicalGroupExpenseVoidHash(retraction))
    expect(await verifyGroupExpenseVoid({ pubkey, void: retraction, signature: voidSig })).toBe(
      true,
    )
    expect(
      await verifyGroupExpenseVoid({
        pubkey,
        void: { ...retraction, groupId: "grp-other" },
        signature: voidSig,
      }),
    ).toBe(false)
    // A void's signature is not an expense's, and vice versa.
    const { signature: expenseSig } = await signGroupExpense({ masterSecret: master, expense })
    expect(await verifyGroupExpenseVoid({ pubkey, void: retraction, signature: expenseSig })).toBe(
      false,
    )

    const settlement = {
      groupId: expense.groupId,
      fromTag: "bob",
      toTag: "alice",
      amount: 1500n,
      txHash: `0x${"cd".repeat(32)}`,
    }
    const { signature: settleSig, settlementHash } = await signGroupSettlement({
      masterSecret: master,
      settlement,
    })
    expect(settlementHash).toBe(canonicalGroupSettlementHash(settlement))
    expect(await verifyGroupSettlement({ pubkey, settlement, signature: settleSig })).toBe(true)
    expect(
      await verifyGroupSettlement({
        pubkey,
        settlement: { ...settlement, toTag: "carol" },
        signature: settleSig,
      }),
    ).toBe(false)
  })
})

describe("settle-up round signatures", () => {
  const round: GroupSettlementRoundSigningInput = {
    groupId: "grp-ski-trip",
    round: "rnd-1",
    edges: [
      { fromTag: "bob", toTag: "alice", amount: 1500n },
      { fromTag: "carol", toTag: "alice", amount: 500n },
    ],
    proposedBy: "alice",
    proposedAt: 1_756_000_300_000,
  }

  it("matches the pinned byte layout front-core recomputes", () => {
    const expected = sha256ToField([
      prefixed([
        "obsidion/group-settlement-round:1",
        "grp-ski-trip",
        "rnd-1",
        "2",
        "bob",
        "alice",
        "1500",
        "carol",
        "alice",
        "500",
        "alice",
        "1756000300000",
      ]),
    ])
    expect(canonicalGroupSettlementRoundHash(round)).toBe(expected.toString())
  })

  it("signs the whole plan, and a reordered or edited plan verifies false", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const { signature, roundHash } = await signGroupSettlementRound({ masterSecret: master, round })
    expect(roundHash).toBe(canonicalGroupSettlementRoundHash(round))
    expect(await verifyGroupSettlementRound({ pubkey, round, signature })).toBe(true)
    const reordered = { ...round, edges: [round.edges[1]!, round.edges[0]!] }
    expect(await verifyGroupSettlementRound({ pubkey, round: reordered, signature })).toBe(false)
    const skimmed = {
      ...round,
      edges: [{ fromTag: "bob", toTag: "alice", amount: 1400n }, round.edges[1]!],
    }
    expect(await verifyGroupSettlementRound({ pubkey, round: skimmed, signature })).toBe(false)
    expect(
      await verifyGroupSettlementRound({
        pubkey,
        round: { ...round, groupId: "grp-other" },
        signature,
      }),
    ).toBe(false)
    expect(
      await verifyGroupSettlementRound({ pubkey, round: { ...round, round: "rnd-2" }, signature }),
    ).toBe(false)
  })
})

describe("Buffer identity", () => {
  /**
   * `sha256ToField` gates its input on `Buffer.isBuffer` against whichever Buffer is global. Under a
   * bundler the polyfill and the global are different classes, and a foreign instance — or a plain
   * `Uint8Array` — fails that check, so every group signature would throw. Swapping the global for
   * the polyfill reproduces that split in-process.
   */
  it("hashes and signs when the global Buffer is not the class the message was built with", async () => {
    const globals = globalThis as unknown as { Buffer: typeof PolyfillBuffer }
    const original = globals.Buffer
    expect(PolyfillBuffer).not.toBe(original)
    expect(Buffer.isBuffer(PolyfillBuffer.from([1, 2, 3]))).toBe(false)
    expect(Buffer.isBuffer(new Uint8Array([1, 2, 3]))).toBe(false)

    const expected = canonicalGroupExpenseHash(expense)
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)

    globals.Buffer = PolyfillBuffer
    try {
      expect(canonicalGroupExpenseHash(expense)).toBe(expected)
      const { signature } = await signGroupExpense({ masterSecret: master, expense })
      expect(await verifyGroupExpense({ pubkey, expense, signature })).toBe(true)
    } finally {
      globals.Buffer = original
    }
  })
})
