import { describe, expect, it } from "vitest"
import { createPaidClaims } from "../../../src/engine/messaging/paidClaims"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"

const open = (entries = new Map<string, string>()) =>
  createPaidClaims({ db: openDatabase(memoryBackend(entries)) })

describe("the payer's paid claims", () => {
  it("reads a claim back after the page reopens", async () => {
    const entries = new Map<string, string>()
    await open(entries).save({ requestId: "r1", method: 2, at: 10 })
    expect(await open(entries).get("r1")).toEqual({ requestId: "r1", method: 2, at: 10 })
    expect(await open(entries).get("r2")).toBeUndefined()
  })

  it("keeps the later claim over one said before it", async () => {
    const claims = open()
    await claims.save({ requestId: "r1", method: 2, at: 20 })
    await claims.save({ requestId: "r1", method: 1, at: 10 })
    expect(await claims.get("r1")).toEqual({ requestId: "r1", method: 2, at: 20 })
  })
})
