import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { base64UrlToBytes } from "@obsidion/sdk"
import { openDatabase } from "../../../src/engine/store/database"
import {
  createDoublerGames,
  doublerGameRecord,
  doublerGameRows,
  type DoublerGameRecord,
} from "../../../src/engine/doubler/doublerGames"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import { loadRecords, type RecordSet } from "../../../src/engine/store/persistentStore"

const NS = "obsidion.ns."
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
const GAME = AztecAddress.fromBigIntUnsafe(0xabcdefn)

const created = (seed?: Uint8Array) => ({
  link: { secret: new Fr(5n), classId: new Fr(0xc1a55n), chainId: 31337, rollupVersion: 7, seed },
  game: GAME,
  shortFragment: "fragment",
})

function open(backend: MemoryBackend) {
  return createDoublerGames({ db: openDatabase(backend).scoped(NS) })
}

describe("createDoublerGames", () => {
  it("keeps a game's seed across a reopen, and never its secret", async () => {
    const backend = memoryBackend()
    const games = open(backend)
    await games.ready
    const record = doublerGameRecord(created(SEED), 1_000, "op-1")
    await games.put(record)

    const reopened = open(backend)
    await reopened.ready
    const [saved] = await loadRecords(reopened.view)
    expect(saved).toEqual(record)
    expect(base64UrlToBytes(saved!.seed)).toEqual(SEED)
    expect([...backend.entries.values()].some((raw) => raw.includes(new Fr(5n).toString()))).toBe(
      false,
    )
  })

  it("keeps one record per game", async () => {
    const games = open(memoryBackend())
    await games.ready
    await games.put(doublerGameRecord(created(SEED), 1_000))
    await games.put(doublerGameRecord(created(SEED), 2_000))
    expect((await loadRecords(games.view)).map((r) => r.createdAt)).toEqual([2_000])
  })

  it("refuses a link that carries no seed", () => {
    expect(() => doublerGameRecord(created(), 1_000)).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})

describe("doublerGameRows", () => {
  const CURRENT = new Fr(0xc1a55n).toString()
  const POT = new Fr(0x907n).toString()
  const CLASSES = { classic: CURRENT.toUpperCase(), pot: POT }
  const record = (game: string, createdAt: number, extra: Partial<DoublerGameRecord> = {}) => ({
    game,
    seed: "c2VlZA",
    classId: CURRENT,
    chainId: 31337,
    rollupVersion: 7,
    createdAt,
    ...extra,
  })
  const set = <T>(records: T[]): RecordSet<T> => ({ records, loaded: true, failed: false })
  const op = (operationId: string, state: OperationRecord["state"]) =>
    ({ operationId, flow: "doubler-open", summary: "", state, startedAt: 0 } as OperationRecord)

  it("lists the newest game first, names each by its class, and marks a game of another class", () => {
    const rows = doublerGameRows(
      set([
        record("0xa", 1_000),
        record("0xb", 2_000, { classId: new Fr(0x01dn).toString() }),
        record("0xc", 3_000, { classId: POT }),
      ]),
      set([]),
      CLASSES,
    )
    expect(rows.map((r) => [r.record.game, r.variant])).toEqual([
      ["0xc", "pot"],
      ["0xb", undefined],
      ["0xa", "classic"],
    ])
  })

  it("marks a game still opening, and leaves off one whose opening failed", () => {
    const rows = doublerGameRows(
      set([
        record("0xa", 1_000, { operationId: "sent" }),
        record("0xb", 2_000, { operationId: "failed" }),
        record("0xc", 3_000, { operationId: "settled" }),
        record("0xd", 4_000, { operationId: "pruned" }),
      ]),
      set([op("sent", "sent"), op("failed", "failed"), op("settled", "settled")]),
      CLASSES,
    )
    expect(rows.map((r) => [r.record.game, r.opening])).toEqual([
      ["0xd", false],
      ["0xc", false],
      ["0xa", true],
    ])
  })
})
