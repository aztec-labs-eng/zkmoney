import { describe, expect, it } from "vitest"
import type { Hash, Hex } from "viem"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createMoveStore } from "../../src/engine/moves"
import { isMoveSettled, moveTransition } from "../../src/engine/moveTransition"
import type { MoveEvent, MovePhase, MoveRecord } from "../../src/engine/moveTransition"
import { decodeRecord, encodeRecord } from "../../src/engine/persistentStore"

const NOW = 5_000
const TX = `0x${"de".repeat(32)}` as Hash
const DEPOSIT = { inboxIndex: 3n, amount: 98n, messageKey: `0x${"4d".repeat(32)}` as Hex }

const built = {
  id: "wdraw_a",
  featureId: "fea-vault-mock",
  direction: "in" as const,
  amount: 100n,
  quote: {
    routed: 98n,
    relayerTip: 2n,
    conversionOut: 98n,
    conversionMinOut: 97n,
    expectedOut: 96n,
    minOut: 95n,
  },
  route: { steps: [], payloadBytes: 0 },
  nonce: `0x${"01".repeat(32)}` as Hex,
  recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
  scanFrom: 7n,
}
const record = (phase: MovePhase): MoveRecord => ({
  ...built,
  phase,
  startTime: 1_000,
})

const PHASES: MovePhase[] = [
  "burning",
  "burned",
  "released",
  "depositSeen",
  "claimed",
  "failed",
  "migrated",
]
const EVENTS: Record<Exclude<MoveEvent["type"], "built" | "migrated">, MoveEvent> = {
  burned: { type: "burned" },
  released: { type: "released", txHash: TX },
  depositSeen: { type: "depositSeen", txHash: TX, deposit: DEPOSIT },
  claimed: { type: "claimed" },
  observed: { type: "observed", limits: { maxDeposit: 1n, maxRedeem: 1n } },
  scanned: { type: "scanned", to: 9n },
  failed: { type: "failed", failure: { code: "withdrawal.dropped" } },
}

/** The phase each event leaves each phase in; `null` where it changes nothing. */
const TABLE: Record<keyof typeof EVENTS, Record<MovePhase, MovePhase | null>> = {
  burned: {
    burning: "burned",
    burned: null,
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
  released: {
    burning: "released",
    burned: "released",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
  depositSeen: {
    burning: "depositSeen",
    burned: "depositSeen",
    released: "depositSeen",
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
  claimed: {
    burning: null,
    burned: null,
    released: null,
    depositSeen: "claimed",
    claimed: null,
    failed: null,
    migrated: null,
  },
  observed: {
    burning: "burning",
    burned: "burned",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
  scanned: {
    burning: "burning",
    burned: "burned",
    released: "released",
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
  failed: {
    burning: "failed",
    burned: "failed",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
  },
}

describe("moveTransition", () => {
  const cases = Object.entries(TABLE).flatMap(([event, row]) =>
    PHASES.map((phase) => [event as keyof typeof EVENTS, phase, row[phase]] as const),
  )
  it.each(cases)("%s on %s → %s", (event, phase, expected) => {
    const next = moveTransition(record(phase), EVENTS[event], NOW)
    expect(next?.phase ?? null).toBe(expected)
  })

  it("creates a record on built alone, and never over one", () => {
    expect(moveTransition(undefined, { type: "built", record: built }, NOW)).toEqual({
      ...built,
      phase: "burning",
      startTime: NOW,
    })
    expect(moveTransition(record("burning"), { type: "built", record: built }, NOW)).toBe(undefined)
    expect(moveTransition(undefined, EVENTS.burned, NOW)).toBe(undefined)
  })

  it("moves the search cursor forward only", () => {
    const scanned = moveTransition(record("released"), EVENTS.scanned, NOW)
    expect(scanned?.scannedTo).toBe(9n)
    expect(moveTransition(scanned, { type: "scanned", to: 9n }, NOW)).toBe(undefined)
    expect(moveTransition(scanned, { type: "scanned", to: 8n }, NOW)).toBe(undefined)
    expect(moveTransition(scanned, { type: "scanned", to: 10n }, NOW)?.scannedTo).toBe(10n)
  })

  it("keeps the quote's figures and the limits, not what else the reads returned", () => {
    const quote = { ...built.quote, amount: 100n, gasUsed: 9n, usdPerEth: 3n }
    const created = moveTransition(undefined, { type: "built", record: { ...built, quote } }, NOW)
    expect(created?.quote).toEqual(built.quote)
    const limits = { maxDeposit: 1n, maxRedeem: 1n, asOf: 4n }
    const seen = moveTransition(record("burned"), { type: "observed", limits }, NOW)
    expect(seen?.observed).toEqual({ at: NOW, maxDeposit: 1n, maxRedeem: 1n })
  })

  /** The phase a retired rollup's record in each phase takes here. */
  const MIGRATED: Record<MovePhase, MovePhase> = {
    burning: "migrated",
    burned: "migrated",
    released: "migrated",
    depositSeen: "migrated",
    claimed: "claimed",
    failed: "failed",
    migrated: "migrated",
  }
  it.each(PHASES)("migrated from %s creates a record, and never over one", (phase) => {
    const event = { type: "migrated", record: record(phase) } as const
    const created = moveTransition(undefined, event, NOW)
    expect(created?.phase).toBe(MIGRATED[phase])
    if (!isMoveSettled(record(phase))) expect(created?.endTime).toBe(NOW)
    expect(moveTransition(record("burning"), event, NOW)).toBe(undefined)
  })

  it("stamps the end of a terminal phase and keeps what the chain showed", () => {
    const seen = moveTransition(record("released"), EVENTS.depositSeen, NOW)!
    expect(seen).toMatchObject({ deposit: DEPOSIT, l1: { releaseTx: TX, depositTx: TX } })
    expect(moveTransition(seen, EVENTS.claimed, NOW)).toMatchObject({ endTime: NOW })
  })
})

describe("createMoveStore", () => {
  it("lists a move as open until it settles", async () => {
    const moves = createMoveStore({ db: openDatabase(memoryBackend()), now: () => NOW })
    await moves.apply(built.id, { type: "built", record: built })
    expect((await moves.open()).map((r) => r.id)).toEqual([built.id])

    await moves.apply(built.id, EVENTS.failed)
    expect(await moves.open()).toEqual([])
  })
})

describe("createMoveStore: version 1 records", () => {
  const { quote, ...unquoted } = built
  const SDK_QUOTE = {
    ...quote,
    direction: "in",
    amount: 100n,
    proverTip: 0n,
    conversionFee: 0n,
    routeGas: 250_000n,
    minPayout: 2n,
    gasUsed: 400_000n,
    maxFeePerGas: 2n,
    usdPerEth: 3n,
    baseFee: 1n,
    priorityFee: 1n,
  }
  const v1 = (id: string, over: object) => ({ ...record("burned"), id, ...over })

  /** Each version-1 record, and what version 2 keeps of it. */
  const CASES: [string, object, MoveRecord][] = [
    [
      "a waiting move: the quote's figures and the limits, flat",
      v1("wdraw_w", {
        quote: SDK_QUOTE,
        observed: { at: 9, terms: { maxDeposit: 5n, maxRedeem: 6n } },
      }),
      { ...record("burned"), id: "wdraw_w", observed: { at: 9, maxDeposit: 5n, maxRedeem: 6n } },
    ],
    [
      "a claimed move: everything but the quote's other fields",
      v1("wdraw_c", {
        phase: "claimed",
        quote: SDK_QUOTE,
        deposit: DEPOSIT,
        l1: { releaseTx: TX, depositTx: TX },
        endTime: 2_000,
      }),
      {
        ...record("claimed"),
        id: "wdraw_c",
        deposit: DEPOSIT,
        l1: { releaseTx: TX, depositTx: TX },
        endTime: 2_000,
      },
    ],
    [
      "a replayed move, which has no quote",
      { ...unquoted, id: "wdraw_r", phase: "released", startTime: 1_000, replayedFrom: "0x0b" },
      { ...unquoted, id: "wdraw_r", phase: "released", startTime: 1_000, replayedFrom: "0x0b" },
    ],
  ]

  const seeded = async (version: string, records: [string, object][]) => {
    const db = openDatabase(memoryBackend())
    await db.write(async (w) => {
      w.put("acct/meta/moves", version)
      for (const [id, saved] of records) w.put(`acct/moves/${id}`, encodeRecord(saved))
    })
    return db
  }

  it("keeps what version 2 holds of each, and indexes it again", async () => {
    const db = await seeded(
      "1",
      CASES.map(([, saved]) => [(saved as MoveRecord).id, saved]),
    )
    const moves = createMoveStore({ db })
    for (const [, saved, expected] of CASES) {
      const id = (saved as MoveRecord).id
      expect(await moves.get(id)).toEqual(expected)
      expect(decodeRecord((await db.get(`acct/moves/${id}`))!)).toEqual(expected)
    }
    expect((await moves.open()).map((r) => r.id).sort()).toEqual(["wdraw_r", "wdraw_w"])
    expect(await db.get("acct/meta/moves")).toBe("2")
  })

  it("refuses a version it does not know", async () => {
    const moves = createMoveStore({ db: await seeded("7", []) })
    await expect(moves.ready).rejects.toMatchObject({ code: "invariant" })
  })
})
