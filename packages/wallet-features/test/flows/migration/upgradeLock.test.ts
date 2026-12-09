import { describe, expect, it } from "vitest"
import {
  createRotationMarks,
  loadRecords,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import {
  acquireUpgradeLock,
  markNewAccountHere,
  recordRetiredSourceRead,
  releaseUpgradeLock,
  retiredSourceSettled,
  upgradeLock,
  type UpgradeLockSession,
} from "../../../src/flows/migration/upgradeLock"

const SOURCE = "0x" + "05".repeat(20)
const OTHER = "0x" + "06".repeat(20)
const tip = (number: bigint) => ({ number, hash: `0x${number.toString(16)}` })
const empty = (number: bigint, priorFinal: boolean) => ({
  empty: true as const,
  tip: tip(number),
  priorFinal,
})

/**
 * A session over an in-memory wallet store, with no saved upgrade runs, and its rotation marks;
 * `move` commits a mark the way an identity move does.
 */
async function sessionOf() {
  const items = new Map<string, string>()
  const db = openDatabase(memoryBackend())
  const rotationMarks = createRotationMarks({ db })
  await rotationMarks.ready
  const session: UpgradeLockSession = {
    page: {
      config: { oxideProfile: { portal: "0x" + "0a".repeat(20) } },
      platform: {
        storage: {
          wallet: {
            getItem: (key) => items.get(key) ?? null,
            setItem: (key, value) => void items.set(key, value),
            removeItem: (key) => void items.delete(key),
            commitItem: async (key, value) => void items.set(key, value),
            commitTransaction: async (ops) => {
              for (const [key, value] of ops) {
                if (value === null) items.delete(key)
                else items.set(key, value)
              }
            },
          },
          account: { getItem: async () => null } as never,
        },
      },
    },
    rotationMarks,
  }
  const move = async (from: string, to: string) => {
    await db.write((w) => rotationMarks.moved(from, to, w))
    await loadRecords(rotationMarks.view)
  }
  return { session, page: session.page, move }
}

describe("an account a rotation moved", () => {
  it("is settled when it moved a new account made here", async () => {
    const { session, page, move } = await sessionOf()
    markNewAccountHere(page, "0xa1")
    await move("0xa1", "0xb1")

    expect(upgradeLock(session, "0xb1")).toEqual({ state: "released" })
    expect(retiredSourceSettled(session, "0xb1", SOURCE)).toBe(true)
  })

  it("keeps what the moved account had settled, and reads the rest", async () => {
    const { session, page, move } = await sessionOf()
    await releaseUpgradeLock(page, "0xa2")
    recordRetiredSourceRead(session, "0xa2", SOURCE, empty(100n, false))
    recordRetiredSourceRead(session, "0xa2", SOURCE, empty(200n, true))
    recordRetiredSourceRead(session, "0xa2", OTHER, empty(100n, false))

    await move("0xa2", "0xB2")

    expect(upgradeLock(session, "0xb2")).toEqual({ state: "released" })
    expect(retiredSourceSettled(session, "0xb2", SOURCE)).toBe(true)
    expect(retiredSourceSettled(session, "0xb2", OTHER)).toBe(false)
  })

  it("stays unread when the moved account was not current here", async () => {
    const { session, page, move } = await sessionOf()
    await acquireUpgradeLock(page, "0xa3", 7n)

    await move("0xa3", "0xb3")

    expect(upgradeLock(session, "0xb3")).toEqual({ state: "pending" })
    expect(retiredSourceSettled(session, "0xb3", SOURCE)).toBe(false)
  })

  it("stays unread when moves lead back to it and none was current here", async () => {
    const { session, move } = await sessionOf()
    await move("0xa4", "0xb4")
    await move("0xb4", "0xa4")

    expect(upgradeLock(session, "0xa4")).toEqual({ state: "pending" })
    expect(retiredSourceSettled(session, "0xb4", SOURCE)).toBe(false)
  })
})
