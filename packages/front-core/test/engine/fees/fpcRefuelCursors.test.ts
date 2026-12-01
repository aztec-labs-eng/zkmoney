import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { createFpcRefuelCursors } from "../../../src/engine/fees/fpcRefuelCursors"

const FPC = "0xfc"
const PORTAL = "0xaa"

describe("the FPC refuel cursors", () => {
  it("keeps a portal's further cursor over a write behind it", async () => {
    const cursors = open()
    await cursors.save(FPC, { portal: PORTAL, block: 20n })
    await cursors.save(FPC, { portal: PORTAL, block: 10n })
    expect(await cursors.get(FPC)).toEqual({ portal: PORTAL, block: 20n })
  })

  it("replaces another portal's cursor, even one further on", async () => {
    const cursors = open()
    await cursors.save(FPC, { portal: PORTAL, block: 20n })
    await cursors.save(FPC, { portal: "0xbb", block: 10n })
    expect(await cursors.get(FPC)).toEqual({ portal: "0xbb", block: 10n })
  })

  it("reads a cursor back after the page reopens", async () => {
    const entries = new Map<string, string>()
    await open(entries).save(FPC, { portal: PORTAL, block: 2n ** 60n })
    expect(await open(entries).get(FPC)).toEqual({ portal: PORTAL, block: 2n ** 60n })
  })
})

function open(entries = new Map<string, string>()) {
  return createFpcRefuelCursors({ db: openDatabase(memoryBackend(entries)) })
}
