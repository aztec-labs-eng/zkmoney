import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { createPool } from "../src/db/pool.js"
import { PgGoldenTicketStore } from "../src/stores/PgGoldenTicketStore.js"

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
        unreconciled: false,
      },
      {
        nullifier: second,
        userAddress: null,
        boundNameHash: null,
        boundDeadline: null,
        unreconciled: false,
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
      unreconciled: false,
    })

    // A retired grant no longer binds the ticket.
    await pool.query("UPDATE terms_grants SET retired_at = now() WHERE name_hash = $1", [buf(name)])
    expect((await store.ticketsFor(subject))[0].boundNameHash).toBeNull()
  })
})

describe("migration 022 — grants issued before ticket binding", () => {
  const sql = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../src/db/migrations/022_golden_tickets_reconcile.sql",
    ),
    "utf-8",
  )
  const buf = (h: string) => Buffer.from(h.slice(2), "hex")
  const NAME_A = `0x${"11".repeat(32)}`
  const NAME_B = `0x${"22".repeat(32)}`
  const NAME_C = `0x${"33".repeat(32)}`
  const TICKET_2 = `0x${"bc".repeat(32)}`
  const TICKET_3 = `0x${"cd".repeat(32)}`
  const other = `0x${"de".repeat(20)}`
  const reducedRow = (name: string, nonce: number) =>
    pool.query(
      "INSERT INTO terms_grants (name_hash, nonce, fee, min_deposit, reduced) VALUES ($1, $2, 500, 0, true)",
      [buf(name), nonce],
    )
  const claimed = (name: string, keyId: string) =>
    pool.query(
      `INSERT INTO domain_claims (key_id, name_hash, user_address, nonce, deadline, status)
       VALUES ($1, $2, $3, $4, 1, 'issued')`,
      [keyId, buf(name), buf(owner), Math.floor(Math.random() * 1e9)],
    )

  beforeEach(async () => {
    await pool.query("TRUNCATE domain_claims, name_reservations")
    // The state the migration finds: binding columns exist, the reconciliation mark does not.
    await pool.query("ALTER TABLE golden_tickets DROP COLUMN IF EXISTS unreconciled")
  })

  it("binds a subject's one pre-binding grant to its one ticket, by claim ledger or reservation", async () => {
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, `bootstrap-key:${subject.toUpperCase()}`)
    await store.redeem({ nullifier: TICKET_2, subject: other, owner: other })
    await reducedRow(NAME_B, 2)
    await pool.query(
      "INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, 1)",
      [buf(NAME_B), `bootstrap-key:${other}`],
    )
    await pool.query(sql)
    expect((await store.ticketsFor(subject))[0]).toMatchObject({
      boundNameHash: NAME_A,
      unreconciled: false,
    })
    expect((await store.ticketsFor(other))[0]).toMatchObject({
      boundNameHash: NAME_B,
      unreconciled: false,
    })
  })

  it("marks a subject's tickets unreconciled when its grants cannot be attributed one to one", async () => {
    await store.redeem({ nullifier, subject, owner })
    await store.redeem({ nullifier: TICKET_2, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, `bootstrap-key:${subject}`)
    // A grant that names no subject at all is left alone, and its ticket stays spendable.
    await store.redeem({ nullifier: TICKET_3, subject: other, owner: other })
    await reducedRow(NAME_C, 3)
    await pool.query(sql)
    const mine = await store.ticketsFor(subject)
    expect(mine.map((t) => [t.boundNameHash, t.unreconciled])).toEqual([
      [null, true],
      [null, true],
    ])
    expect((await store.ticketsFor(other))[0]).toMatchObject({
      boundNameHash: null,
      unreconciled: false,
    })
  })

  it("is skipped as a whole on a second run", async () => {
    await pool.query(sql)
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, `bootstrap-key:${subject}`)
    await expect(pool.query(sql)).rejects.toThrow(/already exists/)
    expect((await store.ticketsFor(subject))[0]).toMatchObject({
      boundNameHash: null,
      unreconciled: false,
    })
  })
})
