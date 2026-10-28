import { describe, expect, it } from "vitest"
import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import {
  buildGroupExpense,
  buildGroupExpenseVoid,
  buildGroupSettled,
  buildGroupSettlement,
  buildPaymentRequestAccepted,
  groupExpenseRequestId,
  groupExpenseVoidRequestId,
  groupSettledRequestId,
  groupSettlementRequestId,
} from "../../src/xmtp/buildPaymentRequest.js"
import {
  AztecPaymentRequestContentSchema,
  GROUP_BETWEEN_MAX,
  GROUP_EXPENSE_DESCRIPTION_MAX_BYTES,
  GROUP_SETTLEMENT_EDGE_MAX,
  type AztecPaymentRequestContent,
} from "../../src/xmtp/types.js"

// pnpm test src/xmtp/groupLedgerWire.test.ts

const SIG = `0x${"ab".repeat(64)}`
const TX = `0x${"cd".repeat(32)}`
const GROUP = "grp-ski-trip"

const expenseArgs = {
  groupId: GROUP,
  expenseId: "exp-1",
  payerTag: "alice",
  description: "Dinner at the lodge",
  amountAtomic: 6000n,
  between: ["alice", "bob", "carol"],
  splitKind: "shares" as const,
  weights: [2n, 1n, 1n],
  recordedAt: 1_756_000_000_000,
  recordedBy: "alice",
  signature: SIG,
}

/**
 * Every field the schema declares for one kind, read off the schema itself. A field added to the
 * schema but never copied into the builder's draft leaves this set with a member the built payload
 * has not got — the exact way `potKind` and `potName` were dropped on the wire twice before.
 */
function schemaFields(kind: AztecPaymentRequestContent["kind"]): string[] {
  type Member = { shape: Record<string, { value?: unknown }> }
  const options = (AztecPaymentRequestContentSchema as unknown as { options: Member[] }).options
  const member = options.find((o) => o.shape.kind?.value === kind)
  if (!member) throw new Error(`no schema member for kind ${kind}`)
  return Object.keys(member.shape).sort()
}

/** Through the real codec: JSON encode, byte decode, schema re-parse. */
function roundTrip(content: AztecPaymentRequestContent): AztecPaymentRequestContent {
  const codec = new AztecPaymentRequestCodec()
  return codec.decode(codec.encode(content))
}

describe("group-expense wire", () => {
  it("carries every schema field through build, encode, and decode", () => {
    const built = buildGroupExpense(expenseArgs)
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-expense"))
    expect(built).toEqual({
      kind: "group-expense",
      requestId: groupExpenseRequestId(GROUP, "exp-1"),
      groupId: GROUP,
      expenseId: "exp-1",
      payerTag: "alice",
      description: "Dinner at the lodge",
      amountAtomic: "6000",
      between: ["alice", "bob", "carol"],
      splitKind: "shares",
      weights: ["2", "1", "1"],
      recordedAt: 1_756_000_000_000,
      recordedBy: "alice",
      senderTag: "alice",
      signature: SIG,
    })
    expect(roundTrip(built)).toEqual(built)
  })

  it("defaults senderTag to the recorder and honours an explicit one", () => {
    expect(buildGroupExpense({ ...expenseArgs, senderTag: "bob" })).toMatchObject({
      recordedBy: "alice",
      senderTag: "bob",
    })
  })

  it("omits weights on an equal split and keeps the rest of the payload", () => {
    const built = buildGroupExpense({
      ...expenseArgs,
      splitKind: "equal",
      weights: undefined,
    })
    expect("weights" in built).toBe(false)
    expect(roundTrip(built)).toEqual(built)
    expect(() =>
      buildGroupExpense({ ...expenseArgs, splitKind: "equal", weights: [1n, 1n, 1n] }),
    ).toThrow()
  })

  it("requires exact weights to account for the whole amount", () => {
    const exact = { ...expenseArgs, splitKind: "exact" as const, weights: [3000n, 2000n, 1000n] }
    expect(buildGroupExpense(exact)).toMatchObject({ weights: ["3000", "2000", "1000"] })
    expect(() => buildGroupExpense({ ...exact, weights: [3000n, 2000n, 999n] })).toThrow(
      /sum to amountAtomic/,
    )
  })

  it("caps the description in BYTES, not code points", () => {
    const asciiAtCap = "x".repeat(GROUP_EXPENSE_DESCRIPTION_MAX_BYTES)
    expect(asciiAtCap.length).toBe(64)
    expect(buildGroupExpense({ ...expenseArgs, description: asciiAtCap })).toMatchObject({
      description: asciiAtCap,
    })
    // 22 astral emoji: 22 code points, 88 UTF-8 bytes. `.max(64)` would wave this through.
    const emoji = "\u{1F600}".repeat(22)
    expect([...emoji]).toHaveLength(22)
    expect(new TextEncoder().encode(emoji).length).toBe(88)
    expect(() => buildGroupExpense({ ...expenseArgs, description: emoji })).toThrow(/UTF-8 bytes/)
    expect(() => buildGroupExpense({ ...expenseArgs, description: "x".repeat(65) })).toThrow(
      /UTF-8 bytes/,
    )
  })

  it("bounds the split roster and fails closed on a malformed one", () => {
    const tags = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`)
    const ones = (n: number) => Array.from({ length: n }, () => 1n)
    const atCap = {
      ...expenseArgs,
      between: tags(GROUP_BETWEEN_MAX),
      weights: ones(GROUP_BETWEEN_MAX),
    }
    expect(buildGroupExpense(atCap).kind).toBe("group-expense")
    expect(() =>
      buildGroupExpense({
        ...expenseArgs,
        between: tags(GROUP_BETWEEN_MAX + 1),
        weights: ones(GROUP_BETWEEN_MAX + 1),
      }),
    ).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, between: [], weights: [] })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, weights: [2n, 1n] })).toThrow(
      /must match between/,
    )
    expect(() => buildGroupExpense({ ...expenseArgs, between: ["alice", "bob", "alice"] })).toThrow(
      /duplicate tags/,
    )
    expect(() => buildGroupExpense({ ...expenseArgs, weights: [2n, 1n, 0n] })).toThrow(
      /greater than zero/,
    )
  })

  it("rejects a non-positive amount and a malformed signature", () => {
    expect(() => buildGroupExpense({ ...expenseArgs, amountAtomic: 0n })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, amountAtomic: "-1" })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, amountAtomic: "1.5" })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, signature: "0xab" })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, payerTag: "" })).toThrow()
    expect(() => buildGroupExpense({ ...expenseArgs, recordedAt: -1 })).toThrow()
  })

  it("normalizes amounts so a string and a bigint land on the same wire value", () => {
    const fromString = buildGroupExpense({ ...expenseArgs, amountAtomic: "6000" })
    expect(buildGroupExpense(expenseArgs)).toEqual(fromString)
  })
})

describe("group-expense-void wire", () => {
  it("carries every schema field through build, encode, and decode", () => {
    const built = buildGroupExpenseVoid({
      groupId: GROUP,
      expenseId: "exp-1",
      recordedBy: "alice",
      voidedAt: 1_756_000_100_000,
      signature: SIG,
    })
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-expense-void"))
    expect(built).toEqual({
      kind: "group-expense-void",
      requestId: groupExpenseVoidRequestId(GROUP, "exp-1"),
      groupId: GROUP,
      expenseId: "exp-1",
      recordedBy: "alice",
      voidedAt: 1_756_000_100_000,
      senderTag: "alice",
      signature: SIG,
    })
    expect(roundTrip(built)).toEqual(built)
    const bare = buildGroupExpenseVoid({
      groupId: GROUP,
      expenseId: "exp-1",
      recordedBy: "alice",
      signature: SIG,
    })
    expect("voidedAt" in bare).toBe(false)
  })

  it("rejects a missing recorder or a malformed signature", () => {
    const args = { groupId: GROUP, expenseId: "exp-1", recordedBy: "alice", signature: SIG }
    expect(() => buildGroupExpenseVoid({ ...args, recordedBy: "" })).toThrow()
    expect(() => buildGroupExpenseVoid({ ...args, signature: "0x00" })).toThrow()
  })
})

describe("group-settled wire", () => {
  const args = {
    groupId: GROUP,
    fromTag: "bob",
    toTag: "alice",
    amountAtomic: 1500n,
    txHash: TX,
    round: "rnd-1",
    settledAt: 1_756_000_200_000,
    networkId: "aztec-sandbox",
    signature: SIG,
  }

  it("carries every schema field through build, encode, and decode", () => {
    const built = buildGroupSettled(args)
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-settled"))
    expect(built).toEqual({
      kind: "group-settled",
      requestId: groupSettledRequestId(GROUP, TX),
      groupId: GROUP,
      fromTag: "bob",
      toTag: "alice",
      amountAtomic: "1500",
      txHash: TX,
      round: "rnd-1",
      settledAt: 1_756_000_200_000,
      networkId: "aztec-sandbox",
      senderTag: "bob",
      signature: SIG,
    })
    expect(roundTrip(built)).toEqual(built)
  })

  it("leaves the optional fields off the wire when absent", () => {
    const built = buildGroupSettled({
      ...args,
      networkId: undefined,
      round: undefined,
      settledAt: undefined,
    })
    expect("networkId" in built).toBe(false)
    expect("round" in built).toBe(false)
    expect("settledAt" in built).toBe(false)
    expect(built).toMatchObject({ senderTag: "bob", signature: SIG })
    expect(roundTrip(built)).toEqual(built)
  })

  it("lowercases the tx hash and rejects a malformed one or a zero amount", () => {
    expect(
      buildGroupSettled({ ...args, txHash: TX.toUpperCase().replace("0X", "0x") }),
    ).toMatchObject({ txHash: TX })
    expect(() => buildGroupSettled({ ...args, txHash: "0xdead" })).toThrow()
    expect(() => buildGroupSettled({ ...args, amountAtomic: 0n })).toThrow()
  })
})

describe("group-settlement round wire", () => {
  const roundArgs = {
    groupId: GROUP,
    round: "rnd-1",
    edges: [
      { fromTag: "bob", toTag: "alice", amountAtomic: 1500n },
      { fromTag: "carol", toTag: "alice", amountAtomic: 500n },
    ],
    proposedBy: "alice",
    proposedAt: 1_756_000_300_000,
    signature: SIG,
  }

  it("carries the whole plan in one message with every schema field", () => {
    const built = buildGroupSettlement(roundArgs)
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-settlement"))
    expect(built).toEqual({
      kind: "group-settlement",
      requestId: groupSettlementRequestId(GROUP, "rnd-1"),
      groupId: GROUP,
      round: "rnd-1",
      edges: [
        { fromTag: "bob", toTag: "alice", amountAtomic: "1500" },
        { fromTag: "carol", toTag: "alice", amountAtomic: "500" },
      ],
      proposedBy: "alice",
      proposedAt: 1_756_000_300_000,
      senderTag: "alice",
      signature: SIG,
    })
    expect(roundTrip(built)).toEqual(built)
  })

  it("bounds the edge list at one fewer than the roster and rejects an empty plan", () => {
    const edge = (i: number) => ({ fromTag: `m${i}`, toTag: "alice", amountAtomic: 1n })
    const edges = (n: number) => Array.from({ length: n }, (_, i) => edge(i))
    expect(
      buildGroupSettlement({ ...roundArgs, edges: edges(GROUP_SETTLEMENT_EDGE_MAX) }).kind,
    ).toBe("group-settlement")
    expect(() =>
      buildGroupSettlement({ ...roundArgs, edges: edges(GROUP_SETTLEMENT_EDGE_MAX + 1) }),
    ).toThrow()
    expect(() => buildGroupSettlement({ ...roundArgs, edges: [] })).toThrow()
  })

  it("rejects a zero-amount or malformed edge", () => {
    expect(() =>
      buildGroupSettlement({
        ...roundArgs,
        edges: [{ fromTag: "bob", toTag: "alice", amountAtomic: 0n }],
      }),
    ).toThrow()
    expect(() =>
      buildGroupSettlement({
        ...roundArgs,
        edges: [{ fromTag: "", toTag: "alice", amountAtomic: 1n }],
      }),
    ).toThrow()
    expect(() => buildGroupSettlement({ ...roundArgs, signature: "0xab" })).toThrow()
  })
})

describe("request-accepted joiner address", () => {
  const l2 = `0x${"1f".repeat(32)}`

  it("carries the joiner's own L2 address, lowercased", () => {
    const accepted = buildPaymentRequestAccepted({
      requestId: "r1",
      networkId: "aztec-sandbox",
      joinerTag: "bob",
      joinerL2Address: l2.toUpperCase().replace("0X", "0x"),
    })
    expect(accepted).toMatchObject({ joinerTag: "bob", joinerL2Address: l2 })
    expect(roundTrip(accepted)).toEqual(accepted)
  })

  it("stays optional and rejects a malformed address", () => {
    const plain = buildPaymentRequestAccepted({ requestId: "r1", networkId: "n" })
    expect("joinerL2Address" in plain).toBe(false)
    expect(() =>
      buildPaymentRequestAccepted({ requestId: "r1", networkId: "n", joinerL2Address: "0xabc" }),
    ).toThrow()
  })
})
