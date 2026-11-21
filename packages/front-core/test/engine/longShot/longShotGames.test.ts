import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createDoublerGames, doublerGameRecord } from "../../../src/engine/doubler/doublerGames"
import { createLongShotGames, longShotGameRecord } from "../../../src/engine/longShot/longShotGames"
import { openDatabase } from "../../../src/engine/store/database"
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

describe("createLongShotGames", () => {
  it("keeps its games apart from the doubler's in one database, across a reopen", async () => {
    const backend = memoryBackend()
    const db = () => openDatabase(backend).scoped(NS)
    const longShots = createLongShotGames({ db: db() })
    const doublers = createDoublerGames({ db: db() })
    await Promise.all([longShots.ready, doublers.ready])
    const shot = longShotGameRecord(created(0xa1n), 1_000, "op-1")
    await longShots.put(shot)
    await doublers.put(doublerGameRecord(created(0xb2n), 2_000))

    const reopened = createLongShotGames({ db: db() })
    await reopened.ready
    expect(await loadRecords(reopened.view)).toEqual([shot])
    const reopenedDoublers = createDoublerGames({ db: db() })
    await reopenedDoublers.ready
    expect((await loadRecords(reopenedDoublers.view)).map((r) => r.createdAt)).toEqual([2_000])
  })
})
