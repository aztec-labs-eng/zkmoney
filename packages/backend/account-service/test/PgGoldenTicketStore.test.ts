import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { createPool } from "../src/db/pool.js"
import { PgGoldenTicketStore } from "../src/stores/PgGoldenTicketStore.js"

const pool = createPool()
const store = new PgGoldenTicketStore(pool)
const nullifier = `0x${"ab".repeat(32)}`
const subject = `0x${"cd".repeat(20)}`
const owner = `0x${"ef".repeat(20)}`

beforeEach(async () => {
  await pool.query("TRUNCATE golden_tickets, entitlements")
})
afterAll(() => pool.end())

describe("golden ticket concurrent redemption", () => {
  it("grants once and makes simultaneous same-subject retries idempotent", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => store.redeem({ nullifier, subject, owner })),
    )
    expect(results.filter((r) => r === "created")).toHaveLength(1)
    expect(results.filter((r) => r === "repeat")).toHaveLength(11)
    expect((await pool.query("SELECT subject, camp FROM entitlements")).rows).toEqual([
      { subject, camp: "paylink" },
    ])
    expect((await pool.query("SELECT subject FROM golden_tickets")).rows).toEqual([{ subject }])
  })

  it("grants only the winner when different subjects race for one ticket", async () => {
    const subjects = Array.from(
      { length: 12 },
      (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`,
    )
    const results = await Promise.allSettled(
      subjects.map((subject) => store.redeem({ nullifier, subject, owner })),
    )
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ status: 409, message: "ticket_spent" })
      } else {
        expect(result.value).toBe("created")
      }
    }
    const winner = subjects[results.findIndex((r) => r.status === "fulfilled")]
    expect((await pool.query("SELECT subject FROM golden_tickets")).rows).toEqual([
      { subject: winner },
    ])
    expect((await pool.query("SELECT subject, camp FROM entitlements")).rows).toEqual([
      { subject: winner, camp: "paylink" },
    ])
  })
})
