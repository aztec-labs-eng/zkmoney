import { describe, expect, it } from "vitest"
import {
  decodeSeat,
  encodeSeat,
  lockAtomic,
  readTable,
  roulettePlayers,
  spinDigest,
  tableKey,
} from "../../../src/features/requests/roulette/roulette"

const REQUEST = "0x00" + "ab".repeat(31)
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const seat = (tag: string, n: number) => encodeSeat({ tag, lockTx: tx(n) })

describe("roulette", () => {
  it("reads the seat count from the query", () => {
    expect(roulettePlayers("?roulette=4")).toBe(4)
    expect(roulettePlayers("")).toBeUndefined()
    expect(roulettePlayers("?roulette=1")).toBeUndefined()
    expect(roulettePlayers("?roulette=9")).toBeUndefined()
    expect(roulettePlayers("?roulette=3x")).toBeUndefined()
  })

  it("locks the whole bill", () => {
    expect(lockAtomic(31_000_000n, 4)).toBe(124_000_000n)
  })

  it("derives one table key from the request id", () => {
    expect(tableKey(REQUEST).seed).toEqual(tableKey(REQUEST).seed)
    expect(tableKey(REQUEST).seed).not.toEqual(tableKey("0x01").seed)
  })

  it("round-trips a seat and refuses a malformed one", () => {
    expect(decodeSeat(seat("alice", 1))).toEqual({ tag: "alice", lockTx: tx(1) })
    expect(decodeSeat(new TextEncoder().encode('{"v":1,"tag":"a","tx":"0x12"}'))).toBeUndefined()
    expect(decodeSeat(new TextEncoder().encode("not json"))).toBeUndefined()
  })

  it("stays open until every seat is taken, keeping each tag's first seat", () => {
    const table = readTable(REQUEST, [seat("alice", 1), seat("alice", 2), seat("bob", 3)], 3)
    expect(table.phase).toBe("open")
    expect(table.seats.map((s) => s.tag)).toEqual(["alice", "bob"])
  })

  it("picks the loser from the digest of the request and every lock", () => {
    const records = [seat("alice", 1), seat("bob", 2), seat("carol", 3), seat("dave", 4)]
    const table = readTable(REQUEST, records, 3)
    if (table.phase !== "spun") throw new Error("expected a spun table")
    expect(table.seats.map((s) => s.tag)).toEqual(["alice", "bob", "carol"])
    expect(table.digest).toBe(spinDigest(REQUEST, table.seats))
    expect(table.loser).toBe(Number(BigInt(table.digest) % 3n))
    expect(readTable(REQUEST, records, 3)).toEqual(table)
  })
})
