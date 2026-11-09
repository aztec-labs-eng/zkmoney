// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Hash, Hex } from "viem"
import { moveTransition } from "../../src/engine/moveTransition"
import type {
  BuiltMove,
  MoveEvent,
  MovePhase,
  MoveRecord,
  ReplayedMove,
} from "../../src/engine/moveTransition"

const NOW = 5_000
const TX = `0x${"de".repeat(32)}` as Hash
const TO = `0x${"42".repeat(20)}` as const
const DEPOSIT = { inboxIndex: 3n, amount: 98n, messageKey: `0x${"4d".repeat(32)}` as Hex }

const built: BuiltMove = {
  id: "wdraw_a",
  holdingId: "sky",
  rail: "skyEscrow",
  escrow: { factory: `0x${"fa".repeat(20)}`, address: `0x${"e5".repeat(20)}`, tip: 1n },
  direction: "in",
  amount: 100n,
  quote: {
    routed: 98n,
    relayerTip: 2n,
    conversionOut: 98n,
    conversionMinOut: 97n,
    expectedOut: 96n,
    minOut: 95n,
  },
  withdrawalLocalId: "wdraw_a",
  nonce: `0x${"01".repeat(32)}`,
  recipientCommitment: `0x${"0c".repeat(32)}`,
  scanFrom: 7n,
  startTime: 1_000,
}
const record = (phase: MovePhase): MoveRecord => ({ ...built, phase })

const PHASES: MovePhase[] = [
  "burning",
  "burned",
  "released",
  "depositSeen",
  "claimed",
  "failed",
  "recovered",
  "migrated",
]
type Changing = Exclude<MoveEvent["type"], "built" | "replayed" | "migrated">
const EVENTS: Record<Changing, MoveEvent> = {
  burnMined: { type: "burnMined" },
  released: { type: "released", txHash: TX },
  scanned: { type: "scanned", to: 9n },
  depositSeen: { type: "depositSeen", txHash: TX, deposit: DEPOSIT },
  claimed: { type: "claimed", at: NOW },
  observed: { type: "observed", limits: { maxDeposit: 1n, maxRedeem: 1n }, at: NOW },
  failed: { type: "failed", failure: { code: "withdrawal.dropped" }, at: NOW },
  recovered: { type: "recovered", txHash: TX, to: TO, at: NOW },
}

/** The phase each event leaves each phase in; `null` where it changes nothing. */
const TABLE: Record<Changing, Record<MovePhase, MovePhase | null>> = {
  burnMined: {
    burning: "burned",
    burned: null,
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  released: {
    burning: "released",
    burned: "released",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  scanned: {
    burning: "burning",
    burned: "burned",
    released: "released",
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  depositSeen: {
    burning: "depositSeen",
    burned: "depositSeen",
    released: "depositSeen",
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  claimed: {
    burning: null,
    burned: null,
    released: null,
    depositSeen: "claimed",
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  observed: {
    burning: "burning",
    burned: "burned",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  failed: {
    burning: "failed",
    burned: "failed",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
  recovered: {
    burning: "recovered",
    burned: "recovered",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
    recovered: null,
    migrated: null,
  },
}

describe("moveTransition", () => {
  const cases = (Object.keys(TABLE) as Changing[]).flatMap((event) =>
    PHASES.map((phase) => [event, phase, TABLE[event][phase]] as const),
  )
  it.each(cases)("%s on %s → %s", (event, phase, expected) => {
    expect(moveTransition(record(phase), EVENTS[event])?.phase ?? null).toBe(expected)
  })

  it.each(Object.keys(EVENTS) as Changing[])("%s makes no record", (event) => {
    expect(moveTransition(undefined, EVENTS[event])).toBeUndefined()
  })

  it("creates a record on built, in burning, and never over one", () => {
    expect(moveTransition(undefined, { type: "built", record: built })).toEqual(record("burning"))
    expect(moveTransition(record("burned"), { type: "built", record: built })).toBeUndefined()
  })

  it("keeps the quote's figures and the limits, not what else the reads returned", () => {
    const quote = { ...built.quote, gasUsed: 9n }
    const created = moveTransition(undefined, { type: "built", record: { ...built, quote } })
    expect(created?.quote).toEqual(built.quote)
    const limits = { maxDeposit: 1n, maxRedeem: 2n, asOf: 4n }
    const seen = moveTransition(record("burned"), { type: "observed", limits, at: NOW })
    expect(seen?.observed).toEqual({ at: NOW, maxDeposit: 1n, maxRedeem: 2n })
  })

  it("creates a replayed record in the phase the chain shows, and never over one", () => {
    const { quote: _quote, withdrawalLocalId: _local, ...facts } = built
    const replayed: ReplayedMove = {
      ...facts,
      id: "replayed-0x0b",
      phase: "released",
      withdrawalId: `0x${"77".repeat(32)}`,
      replayedFrom: "0x0b",
    }
    const event = { type: "replayed", record: replayed } as const
    expect(moveTransition(undefined, event)).toEqual(replayed)
    expect(moveTransition(record("burned"), event)).toBeUndefined()
  })

  it("moves the search cursor forward only", () => {
    const scanned = moveTransition(record("released"), EVENTS.scanned)
    expect(scanned?.scannedTo).toBe(9n)
    expect(moveTransition(scanned, { type: "scanned", to: 9n })).toBeUndefined()
    expect(moveTransition(scanned, { type: "scanned", to: 8n })).toBeUndefined()
    expect(moveTransition(scanned, { type: "scanned", to: 10n })?.scannedTo).toBe(10n)
  })

  it("records no release tx for a release that names none", () => {
    expect(moveTransition(record("burned"), { type: "released" })?.l1).toBeUndefined()
  })

  it("keeps a seen deposit's release tx, or takes the deposit's on the executor rail", () => {
    const deposited = `0x${"d0".repeat(32)}` as Hash
    const event = { type: "depositSeen", txHash: deposited, deposit: DEPOSIT } as const
    const released = moveTransition(record("burned"), EVENTS.released)
    expect(moveTransition(released, event)).toMatchObject({
      deposit: DEPOSIT,
      l1: { releaseTx: TX, depositTx: deposited },
    })
    const executor: MoveRecord = { ...built, rail: "executor", phase: "burned" }
    expect(moveTransition(executor, event)?.l1).toEqual({
      releaseTx: deposited,
      depositTx: deposited,
    })
    expect(moveTransition(record("burned"), event)?.l1).toEqual({ depositTx: deposited })
  })

  it("stamps the end of a terminal phase with the event's time", () => {
    const seen = moveTransition(record("released"), EVENTS.depositSeen)
    expect(moveTransition(seen, EVENTS.claimed)?.endTime).toBe(NOW)
    expect(moveTransition(record("burned"), EVENTS.recovered)).toMatchObject({
      recoveredTo: TO,
      l1: { recoveryTx: TX },
      endTime: NOW,
    })
    expect(moveTransition(record("burning"), EVENTS.failed)).toMatchObject({
      failure: { code: "withdrawal.dropped" },
      endTime: NOW,
    })
  })

  it("keeps a migrated record's quote figures only, and adds no quote to one without", () => {
    const quote = { ...built.quote, gasUsed: 9n }
    const migrated = (r: MoveRecord) =>
      moveTransition(undefined, { type: "migrated", record: r, at: NOW })
    expect(migrated({ ...record("burned"), quote })?.quote).toEqual(built.quote)
    const { quote: _quote, ...quoteless } = record("burned")
    expect(migrated(quoteless)).not.toHaveProperty("quote")
  })

  /** What a retired rollup's record in each phase becomes here. */
  const MIGRATED: Record<MovePhase, Pick<MoveRecord, "phase" | "endTime">> = {
    burning: { phase: "migrated", endTime: NOW },
    burned: { phase: "migrated", endTime: NOW },
    released: { phase: "migrated", endTime: NOW },
    depositSeen: { phase: "migrated", endTime: NOW },
    claimed: { phase: "claimed", endTime: undefined },
    failed: { phase: "failed", endTime: undefined },
    recovered: { phase: "recovered", endTime: undefined },
    migrated: { phase: "migrated", endTime: undefined },
  }
  it.each(PHASES)("migrated from %s creates a record, and never over one", (phase) => {
    const event = { type: "migrated", record: record(phase), at: NOW } as const
    const created = moveTransition(undefined, event)
    expect({ phase: created?.phase, endTime: created?.endTime }).toEqual(MIGRATED[phase])
    expect(moveTransition(record("burning"), event)).toBeUndefined()
  })
})
