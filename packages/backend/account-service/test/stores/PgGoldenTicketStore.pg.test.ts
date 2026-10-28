import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { createPool } from "../../src/db/pool.js"
import { PgGoldenTicketStore } from "../../src/stores/PgGoldenTicketStore.js"

const pool = createPool()
const store = new PgGoldenTicketStore(pool)
const nullifier = `0x${"ab".repeat(32)}`
const subject = `0x${"cd".repeat(20)}`
const owner = `0x${"ef".repeat(20)}`

beforeEach(async () => {
  await pool.query("TRUNCATE terms_grants, golden_tickets, entitlements")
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

describe("golden ticket lookup", () => {
  const buf = (h: string): Buffer => Buffer.from(h.slice(2), "hex")
  const second = `0x${"ac".repeat(32)}`
  const name = `0x${"11".repeat(32)}`

  it("lists a subject's tickets oldest first with their live binding", async () => {
    await store.redeem({ nullifier, subject, owner })
    await store.redeem({ nullifier: second, subject, owner })
    expect(await store.ticketsFor(subject.toUpperCase())).toEqual([
      {
        nullifier,
        userAddress: null,
        boundNameHash: null,
        boundDeadline: null,
      },
      {
        nullifier: second,
        userAddress: null,
        boundNameHash: null,
        boundDeadline: null,
      },
    ])
    expect(await store.ticketsFor(`0x${"01".repeat(20)}`)).toEqual([])

    await pool.query(
      `INSERT INTO terms_grants (name_hash, nonce, fee, min_deposit, reduced, ticket_nullifier, last_deadline)
       VALUES ($1, 7, 500, 0, true, $2, 1700000000)`,
      [buf(name), buf(nullifier)],
    )
    expect((await store.ticketsFor(subject))[0]).toEqual({
      nullifier,
      userAddress: null,
      boundNameHash: name,
      boundDeadline: 1_700_000_000n,
    })

    // A retired grant no longer binds the ticket.
    await pool.query("UPDATE terms_grants SET retired_at = now() WHERE name_hash = $1", [buf(name)])
    expect((await store.ticketsFor(subject))[0].boundNameHash).toBeNull()
  })
})
