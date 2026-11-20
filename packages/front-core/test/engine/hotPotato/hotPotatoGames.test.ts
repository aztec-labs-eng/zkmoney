import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { openDatabase } from "../../../src/engine/store/database"
import { createDoublerGames, doublerGameRecord } from "../../../src/engine/doubler/doublerGames"
import {
  createHotPotatoGames,
  hotPotatoGameRows,
} from "../../../src/engine/hotPotato/hotPotatoGames"
import type { OperationRecord } from "../../../src/engine/operations/operationTransition"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

const NS = "obsidion.ns."
const SEED = Uint8Array.from({ length: 16 }, (_, i) => i + 1)

const created = (game: bigint) => ({
  link: {
    secret: new Fr(5n),
    classId: new Fr(0xc1a55n),
    chainId: 31337,
    rollupVersion: 7,
    seed: SEED,
  },
  game: AztecAddress.fromBigIntUnsafe(game),
  shortFragment: "fragment",
})

describe("createHotPotatoGames", () => {
  it("keeps its games across a reopen, apart from the doubler's", async () => {
    const backend = memoryBackend()
    const db = () => openDatabase(backend).scoped(NS)
    const potatoes = createHotPotatoGames({ db: db() })
    const doublers = createDoublerGames({ db: db() })
    await Promise.all([potatoes.ready, doublers.ready])
    const potato = doublerGameRecord(created(0xaaan), 1_000, "op-1")
    await potatoes.put(potato)
    await doublers.put(doublerGameRecord(created(0xbbbn), 2_000, "op-2"))

    const reopened = createHotPotatoGames({ db: db() })
    await reopened.ready
    expect(await loadRecords(reopened.view)).toEqual([potato])
  })
})

const op = (operationId: string, state: OperationRecord["state"]): OperationRecord => ({
  operationId,
  flow: "hot-potato-open",
  state,
  startedAt: 1,
})

describe("hotPotatoGameRows", () => {
  it("drops failed openings, sorts newest first, and flags current class and opening state", () => {
    const older = doublerGameRecord(
      { ...created(0x1n), link: { ...created(0x1n).link, classId: new Fr(0x01dn) } },
      100,
      "op-old",
    )
    const failed = doublerGameRecord(created(0x2n), 200, "op-fail")
    const opening = doublerGameRecord(created(0x3n), 300, "op-open")
    const rows = hotPotatoGameRows(
      { records: [older, failed, opening], loaded: true, failed: false },
      {
        records: [op("op-old", "settled"), op("op-fail", "failed"), op("op-open", "sent")],
        loaded: true,
        failed: false,
      },
      new Fr(0xc1a55n).toString(),
    )
    expect(rows).toEqual([
      { record: opening, current: true, opening: true },
      { record: older, current: false, opening: false },
    ])
  })
})
