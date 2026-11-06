import { describe, expect, it } from "vitest"
import type { Hash, Hex } from "viem"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createMoveStore } from "../../src/engine/moves"
import { isMoveSettled, moveTransition } from "../../src/engine/moveTransition"
import type { MoveEvent, MovePhase, MoveRecord } from "../../src/engine/moveTransition"
import { encodeRecord } from "../../src/engine/persistentStore"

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
  "recovered",
]
const TO = `0x${"42".repeat(20)}` as const
const EVENTS: Record<Exclude<MoveEvent["type"], "built" | "migrated">, MoveEvent> = {
  burned: { type: "burned" },
  released: { type: "released", txHash: TX },
  depositSeen: { type: "depositSeen", txHash: TX, deposit: DEPOSIT },
  claimed: { type: "claimed" },
  observed: { type: "observed", limits: { maxDeposit: 1n, maxRedeem: 1n } },
  scanned: { type: "scanned", to: 9n },
  failed: { type: "failed", failure: { code: "withdrawal.dropped" } },
  recovered: { type: "recovered", txHash: TX, to: TO },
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
    recovered: null,
  },
  released: {
    burning: "released",
    burned: "released",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  depositSeen: {
    burning: "depositSeen",
    burned: "depositSeen",
    released: "depositSeen",
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  claimed: {
    burning: null,
    burned: null,
    released: null,
    depositSeen: "claimed",
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  observed: {
    burning: "burning",
    burned: "burned",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  scanned: {
    burning: "burning",
    burned: "burned",
    released: "released",
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  failed: {
    burning: "failed",
    burned: "failed",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
  },
  recovered: {
    burning: "recovered",
    burned: "recovered",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    migrated: null,
    recovered: null,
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
    recovered: "recovered",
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
    expect(moveTransition(record("burned"), EVENTS.recovered, NOW)).toMatchObject({
      recoveredTo: TO,
      l1: { recoveryTx: TX },
      endTime: NOW,
    })
  })

  it("takes a record without a rail: an executor move written before rails", () => {
    expect(record("burned").rail).toBeUndefined()
    expect(moveTransition(record("burned"), EVENTS.released, NOW)?.rail).toBeUndefined()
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

describe("createMoveStore: versions", () => {
  const seeded = async (version: string, records: [string, object][]) => {
    const db = openDatabase(memoryBackend())
    await db.write(async (w) => {
      w.put("acct/meta/moves", version)
      for (const [id, saved] of records) w.put(`acct/moves/${id}`, encodeRecord(saved))
    })
    return db
  }

  it("drops version-1 records, which never shipped, and moves to version 2", async () => {
    const db = await seeded("1", [["wdraw_old", record("burned")]])
    const moves = createMoveStore({ db })
    await moves.ready
    expect(await moves.get("wdraw_old")).toBeUndefined()
    expect(await moves.open()).toEqual([])
    expect(await db.get("acct/moves/wdraw_old")).toBeUndefined()
    expect(await db.get("acct/meta/moves")).toBe("2")
  })

  it("refuses a version it does not know", async () => {
    const moves = createMoveStore({ db: await seeded("7", []) })
    await expect(moves.ready).rejects.toMatchObject({ code: "invariant" })
  })
})
