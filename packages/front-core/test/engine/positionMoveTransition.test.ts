import { describe, expect, it } from "vitest"
import type { VaultMoveQuote } from "@obsidion/sdk"
import type { Hash, Hex } from "viem"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createPositionMoves } from "../../src/engine/positionMoves"
import { positionMoveTransition } from "../../src/engine/positionMoveTransition"
import type {
  PositionMoveEvent,
  PositionMovePhase,
  PositionMoveRecord,
} from "../../src/engine/positionMoveTransition"

const NOW = 5_000
const TX = `0x${"de".repeat(32)}` as Hash
const DEPOSIT = { inboxIndex: 3n, amount: 98n, messageKey: `0x${"4d".repeat(32)}` as Hex }

const built = {
  id: "wdraw_a",
  featureId: "fea-vault-mock",
  direction: "in" as const,
  amount: 100n,
  quote: { routed: 100n } as VaultMoveQuote,
  route: { steps: [], payloadBytes: 0 },
  nonce: `0x${"01".repeat(32)}` as Hex,
  recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
  scanFrom: 7n,
}
const record = (phase: PositionMovePhase): PositionMoveRecord => ({
  ...built,
  phase,
  startTime: 1_000,
})

const PHASES: PositionMovePhase[] = [
  "burning",
  "burned",
  "released",
  "depositSeen",
  "claimed",
  "failed",
]
const EVENTS: Record<Exclude<PositionMoveEvent["type"], "built">, PositionMoveEvent> = {
  burned: { type: "burned" },
  released: { type: "released", txHash: TX },
  depositSeen: { type: "depositSeen", txHash: TX, deposit: DEPOSIT },
  claimed: { type: "claimed" },
  observed: { type: "observed", vault: { maxDeposit: 1n, maxRedeem: 1n } },
  failed: { type: "failed", failure: { code: "withdrawal.dropped" } },
}

/** The phase each event leaves each phase in; `null` where it changes nothing. */
const TABLE: Record<keyof typeof EVENTS, Record<PositionMovePhase, PositionMovePhase | null>> = {
  burned: {
    burning: "burned",
    burned: null,
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
  },
  released: {
    burning: "released",
    burned: "released",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
  },
  depositSeen: {
    burning: "depositSeen",
    burned: "depositSeen",
    released: "depositSeen",
    depositSeen: null,
    claimed: null,
    failed: null,
  },
  claimed: {
    burning: null,
    burned: null,
    released: null,
    depositSeen: "claimed",
    claimed: null,
    failed: null,
  },
  observed: {
    burning: "burning",
    burned: "burned",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
  },
  failed: {
    burning: "failed",
    burned: "failed",
    released: null,
    depositSeen: null,
    claimed: null,
    failed: null,
  },
}

describe("positionMoveTransition", () => {
  const cases = Object.entries(TABLE).flatMap(([event, row]) =>
    PHASES.map((phase) => [event as keyof typeof EVENTS, phase, row[phase]] as const),
  )
  it.each(cases)("%s on %s → %s", (event, phase, expected) => {
    const next = positionMoveTransition(record(phase), EVENTS[event], NOW)
    expect(next?.phase ?? null).toBe(expected)
  })

  it("creates a record on built alone, and never over one", () => {
    expect(positionMoveTransition(undefined, { type: "built", record: built }, NOW)).toEqual({
      ...built,
      phase: "burning",
      startTime: NOW,
    })
    expect(positionMoveTransition(record("burning"), { type: "built", record: built }, NOW)).toBe(
      undefined,
    )
    expect(positionMoveTransition(undefined, EVENTS.burned, NOW)).toBe(undefined)
  })

  it("stamps the end of a terminal phase and keeps what the chain showed", () => {
    const seen = positionMoveTransition(record("released"), EVENTS.depositSeen, NOW)!
    expect(seen).toMatchObject({ deposit: DEPOSIT, l1: { releaseTx: TX, depositTx: TX } })
    expect(positionMoveTransition(seen, EVENTS.claimed, NOW)).toMatchObject({ endTime: NOW })
    expect(positionMoveTransition(record("burned"), EVENTS.observed, NOW)).toMatchObject({
      observed: { at: NOW, vault: { maxRedeem: 1n } },
    })
  })
})

describe("createPositionMoves", () => {
  it("lists a move as open until it settles", async () => {
    const moves = createPositionMoves({ db: openDatabase(memoryBackend()), now: () => NOW })
    await moves.apply(built.id, { type: "built", record: built })
    expect((await moves.open()).map((r) => r.id)).toEqual([built.id])

    await moves.apply(built.id, EVENTS.failed)
    expect(await moves.open()).toEqual([])
  })
})
