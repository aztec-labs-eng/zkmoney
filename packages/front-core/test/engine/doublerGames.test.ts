import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { base64UrlToBytes } from "@obsidion/sdk"
import { openDatabase } from "../../src/engine/database"
import { createDoublerGames, doublerGameRecord } from "../../src/engine/doublerGames"
import { memoryBackend, type MemoryBackend } from "../../src/engine/memoryBackend"
import { loadRecords } from "../../src/engine/persistentStore"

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
