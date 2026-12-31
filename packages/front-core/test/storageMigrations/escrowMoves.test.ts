// @vitest-environment node
/** Savings moves an older build ran through a Sky escrow, read by this build at open. */
import { describe, expect, it } from "vitest"
import type { MovePhase } from "../../src/engine/moves/moveTransition"
import { createMoveStore } from "../../src/engine/moves/moves"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../src/engine/store/persistentStore"

const VERSION_KEY = "acct/meta/moves"
const hash = (byte: string) => `0x${byte.repeat(32)}`
const address = (byte: string) => `0x${byte.repeat(20)}`

/** A move as an older build saved it. */
interface SavedMove {
  id: string
  rebind?: true
  [field: string]: unknown
}

/** The fields every build's move holds. */
const move = (id: string, phase: MovePhase, over: object = {}): SavedMove => ({
  id,
  holdingId: "fea-sky-v6",
  direction: "in",
  amount: 1_000n,
  withdrawalLocalId: id,
  nonce: hash("01"),
  recipientCommitment: hash("0c"),
  scanFrom: 7n,
  phase,
  startTime: 1_000,
  ...over,
})
const escrowMove = (id: string, phase: MovePhase, over: object = {}) =>
  move(id, phase, {
    rail: "skyEscrow",
    escrow: { factory: address("fa"), address: address("e5"), tip: 2n },
    ...over,
  })
const DEPOSIT = { inboxIndex: 3n, amount: 90n, messageKey: hash("0d"), at: 2_000 }

/** A store an older build left at `version`, holding `records`, opened by this one. */
async function upgraded(version: string, records: readonly SavedMove[]) {
  const saved = new Map(records.map((r) => [`acct/moves/${r.id}`, encodeRecord(r)]))
  const backend = memoryBackend(new Map([...saved, [VERSION_KEY, version]]))
  const moves = createMoveStore(openDatabase(backend))
  await moves.ready
  /** The records this build did not rewrite. */
  const untouched = () =>
    records.filter(({ id }) => {
      const key = `acct/moves/${id}`
      return backend.entries.get(key) === saved.get(key)
    })
  return { backend, moves, untouched }
}

describe("a Sky escrow's moves", () => {
  it.each(["1", "2", "3"])(
    "end as failed when a version %s store left them open",
    async (version) => {
      const open = [
        escrowMove("burning", "burning"),
        escrowMove("burned", "burned", { scannedTo: 40n }),
        escrowMove("released", "released", { l1: { releaseTx: hash("a1") } }),
        escrowMove("seen", "depositSeen", { deposit: DEPOSIT, rebind: true }),
      ]
      const { backend, moves } = await upgraded(version, open)
      expect(await moves.open()).toEqual([])
      for (const { rebind: _, ...saved } of open)
        expect(await moves.get(saved.id)).toEqual({
          ...saved,
          phase: "failed",
          failure: { code: "withdrawal.failed" },
          endTime: 1_000,
        })
      expect(backend.entries.get(VERSION_KEY)).toBe("4")
    },
  )

  it.each(["1", "2", "3"])("keep how they settled in a version %s store", async (version) => {
    const claimed = escrowMove("claimed", "claimed", { deposit: DEPOSIT, endTime: 3_000 })
    const settled = [
      claimed,
      escrowMove("recovered", "recovered", { endTime: 3_000, recoveredTo: address("aa") }),
      escrowMove("failed", "failed", { endTime: 3_000, failure: { code: "withdrawal.dropped" } }),
    ]
    const { moves, untouched } = await upgraded(version, [
      ...settled,
      { ...claimed, id: "flagged", rebind: true },
    ])
    expect(untouched()).toEqual(settled)
    // No rail reads an escrow's deposit again.
    expect(await moves.get("flagged")).toEqual({ ...claimed, id: "flagged" })
  })
})

describe("the executor's moves", () => {
  it("are left as a version 3 store saved them, open or flagged to rebind", async () => {
    const executor = { rail: "executor", destination: address("bb") }
    const records = [
      move("burned", "burned", { ...executor, scannedTo: 40n }),
      move("seen", "depositSeen", { ...executor, deposit: DEPOSIT, rebind: true }),
      move("claimed", "claimed", { ...executor, deposit: DEPOSIT, endTime: 3_000 }),
    ]
    const { moves, untouched } = await upgraded("3", records)
    expect(untouched()).toEqual(records)
    expect((await moves.open()).map((r) => r.id).sort()).toEqual(["burned", "seen"])
  })
})
