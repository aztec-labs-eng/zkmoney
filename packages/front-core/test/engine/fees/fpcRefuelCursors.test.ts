import { describe, expect, it } from "vitest"
import { openDatabase, type DatabaseBackend } from "../../../src/engine/store/database"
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

  it("opens on first use, so the page can build it before its database opens", async () => {
    const backend = memoryBackend()
    let opened = false
    const gate = <T>(read: () => Promise<T>) =>
      opened ? read() : Promise.reject(new Error("the wallet store is closed"))
    const closed: DatabaseBackend = {
      get: (key) => gate(() => backend.get(key)),
      getMany: (keys) => gate(() => backend.getMany(keys)),
      range: (prefix, opts) => gate(() => backend.range(prefix, opts)),
      apply: (ops) => gate(() => backend.apply(ops)),
    }
    const cursors = createFpcRefuelCursors({ db: openDatabase(closed) })
    await new Promise((resolve) => setTimeout(resolve, 0))

    opened = true
    await cursors.save(FPC, { portal: PORTAL, block: 1n })
    expect(await cursors.get(FPC)).toEqual({ portal: PORTAL, block: 1n })
  })
})

function open(entries = new Map<string, string>()) {
  return createFpcRefuelCursors({ db: openDatabase(memoryBackend(entries)) })
}
