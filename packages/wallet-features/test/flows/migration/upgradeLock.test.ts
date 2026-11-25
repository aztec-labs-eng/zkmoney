import { describe, expect, it } from "vitest"
import {
  acquireUpgradeLock,
  markNewAccountHere,
  markRotatedHere,
  recordRetiredSourceRead,
  releaseUpgradeLock,
  retiredSourceSettled,
  upgradeLock,
  type UpgradeLockPage,
} from "../../../src/flows/migration/upgradeLock"

const SOURCE = "0x" + "05".repeat(20)
const OTHER = "0x" + "06".repeat(20)
const tip = (number: bigint) => ({ number, hash: `0x${number.toString(16)}` })
const empty = (number: bigint, priorFinal: boolean) => ({
  empty: true as const,
  tip: tip(number),
  priorFinal,
})

/** A page over an in-memory wallet store, with no saved upgrade runs. */
function pageOf(): UpgradeLockPage {
  const items = new Map<string, string>()
  return {
    config: { oxideProfile: { portal: "0x" + "0a".repeat(20) } },
    platform: {
      storage: {
        wallet: {
          getItem: (key) => items.get(key) ?? null,
          setItem: (key, value) => void items.set(key, value),
          removeItem: (key) => void items.delete(key),
          keys: () => [...items.keys()],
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
  }
}

describe("an account a backup add moved", () => {
  it("is settled when it moved a new account made here", () => {
    const page = pageOf()
    markNewAccountHere(page, "0xa1")
    markRotatedHere(page, "0xa1", "0xb1")

    expect(upgradeLock(page, "0xb1")).toEqual({ state: "released" })
    expect(retiredSourceSettled(page, "0xb1", SOURCE)).toBe(true)
  })

  it("keeps what the moved account had settled, and reads the rest", async () => {
    const page = pageOf()
    await releaseUpgradeLock(page, "0xa2")
    recordRetiredSourceRead(page, "0xa2", SOURCE, empty(100n, false))
    recordRetiredSourceRead(page, "0xa2", SOURCE, empty(200n, true))
    recordRetiredSourceRead(page, "0xa2", OTHER, empty(100n, false))

    markRotatedHere(page, "0xa2", "0xB2")

    expect(upgradeLock(page, "0xb2")).toEqual({ state: "released" })
    expect(retiredSourceSettled(page, "0xb2", SOURCE)).toBe(true)
    expect(retiredSourceSettled(page, "0xb2", OTHER)).toBe(false)
  })

  it("stays unread when the moved account was not current here", async () => {
    const page = pageOf()
    await acquireUpgradeLock(page, "0xa3", 7n)

    markRotatedHere(page, "0xa3", "0xb3")

    expect(upgradeLock(page, "0xb3")).toEqual({ state: "pending" })
  })
})
