import { describe, expect, it } from "vitest"
import { createRotationMarks, leftBehind } from "../../../src/engine/account/rotationMarks"
import { readIdentity, stageIdentity } from "../../../src/engine/account/identity"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

const NS = "ns/"
const OLD = `0x${"aa".repeat(32)}`
const NEW = `0x${"BB".repeat(32)}`
const identity = (address: string) => ({ address, handle: "alice", claimedAt: 1 })

/** The namespace's marks as a session opened on `backend` reads them. */
async function reopened(backend: ReturnType<typeof memoryBackend>) {
  return loadRecords(createRotationMarks({ db: openDatabase(backend).scoped(NS) }).view)
}

describe("createRotationMarks", () => {
  it("commits a move's mark with the identity row in one write, or neither", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend)
    const marks = createRotationMarks({ db: db.scoped(NS) })
    await marks.ready
    const move = (crash: boolean) =>
      db.write(async (w) => {
        stageIdentity(w, NS, identity(NEW))
        await marks.moved(OLD, NEW, w.scoped(NS))
        if (crash) throw new Error("crashed before the commit")
      })

    await expect(move(true)).rejects.toThrow()
    expect(await readIdentity(db.scoped(NS))).toBeNull()
    expect(await reopened(backend)).toEqual([])

    await move(false)
    expect(await readIdentity(db.scoped(NS))).toEqual(identity(NEW))
    expect(await reopened(backend)).toEqual([{ to: NEW.toLowerCase(), from: OLD }])
  })

  it("saves nothing for a move that lands where it started", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend).scoped(NS)
    const marks = createRotationMarks({ db })
    await marks.ready

    await db.write((w) => marks.moved(NEW, NEW.toLowerCase(), w))

    expect(await reopened(backend)).toEqual([])
  })

  it("keeps what a catch-up's move left behind until it is settled, then the move alone", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend).scoped(NS)
    const marks = createRotationMarks({ db })
    await marks.ready

    await db.write((w) => marks.moved(OLD, NEW, w, "afterAll"))
    const moved = { to: NEW.toLowerCase(), from: OLD }
    expect(leftBehind(await reopened(backend), NEW)).toEqual({ ...moved, left: "afterAll" })

    await marks.settled(NEW)
    expect(await reopened(backend)).toEqual([moved])
    expect(leftBehind(await reopened(backend), NEW)).toBeUndefined()
  })
})
