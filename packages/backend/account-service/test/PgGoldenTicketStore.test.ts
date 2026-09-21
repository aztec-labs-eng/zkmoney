import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { createPool } from "../src/db/pool.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { PgGoldenTicketStore } from "../src/stores/PgGoldenTicketStore.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"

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
  const policy = new PgNamePolicyStore(pool)
  const claims = new PgClaimStore(pool)
  const buf = (h: string) => Buffer.from(h.slice(2), "hex")
  const NAME_A = `0x${"11".repeat(32)}` as Hex
  const NAME_B = `0x${"22".repeat(32)}` as Hex
  const NAME_C = `0x${"33".repeat(32)}` as Hex
  const TICKET_2 = `0x${"bc".repeat(32)}` as Hex
  const TICKET_3 = `0x${"cd".repeat(32)}` as Hex
  const other = `0x${"de".repeat(20)}`
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 500n, minDeposit: 0n }
  const key = (s: string) => `bootstrap-key:${s}`
  const unspent = async () => false
  const ctx = (
    keyId: string,
    nowSeconds: number,
    ticket?: { nullifier: Hex; unreconciled: boolean },
  ) => ({
    keyId,
    nowSeconds,
    deadline: BigInt(nowSeconds + 3600),
    termsConsumed: unspent,
    ...(ticket
      ? {
          ticket: {
            nullifier: ticket.nullifier,
            userAddress: owner as Address,
            unreconciled: ticket.unreconciled,
          },
        }
      : {}),
  })
  const reducedRow = (name: string, nonce: number) =>
    pool.query(
      "INSERT INTO terms_grants (name_hash, nonce, fee, min_deposit, reduced) VALUES ($1, $2, 500, 0, true)",
      [buf(name), nonce],
    )
  const claimed = (name: string, keyId: string, deadline = 1, createdAt = "now()") =>
    pool.query(
      `INSERT INTO domain_claims (key_id, name_hash, user_address, nonce, deadline, status, created_at)
       VALUES ($1, $2, $3, $4, $5, 'issued', ${createdAt})`,
      [keyId, buf(name), buf(owner), Math.floor(Math.random() * 1e9), deadline],
    )
  const mine = () => store.ticketsFor(subject)

  beforeEach(async () => {
    await pool.query("TRUNCATE domain_claims, name_reservations")
    // The state the migration finds: binding columns exist, the reconciliation mark does not.
    await pool.query("ALTER TABLE golden_tickets DROP COLUMN IF EXISTS unreconciled")
  })

  it("binds a subject's one pre-binding grant to its one ticket, by claim ledger or reservation, with its claim deadline", async () => {
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, key(subject.toUpperCase()), 1_000)
    await claimed(NAME_A, key(subject), 1_100)
    await store.redeem({ nullifier: TICKET_2, subject: other, owner: other })
    await reducedRow(NAME_B, 2)
    await pool.query(
      "INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, 1)",
      [buf(NAME_B), key(other)],
    )
    await pool.query(sql)
    expect((await mine())[0]).toMatchObject({
      boundNameHash: NAME_A,
      boundDeadline: 1_100n,
      unreconciled: false,
    })
    expect((await store.ticketsFor(other))[0]).toMatchObject({
      boundNameHash: NAME_B,
      boundDeadline: null,
      unreconciled: false,
    })
  })

  it("honours a bound claim that outlives the reservation hold, for a stranger and for the ticket's move", async () => {
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, key(subject), 1_100)
    await policy.checkAndReserve(NAME_A, key(subject), 1_002n, 900)
    await pool.query(sql)

    expect(await policy.checkAndReserve(NAME_A, key("stranger"), 1_500n, 1_003)).toBe("ok")
    await expect(
      policy.getOrCreateTerms(NAME_A, 3n, STANDARD, REDUCED, 2, false, ctx(key("stranger"), 1_003)),
    ).rejects.toMatchObject({ name: "TicketBoundError", nameHash: NAME_A })
    const ticket = { nullifier: nullifier as Hex, unreconciled: false }
    await expect(
      policy.getOrCreateTerms(
        NAME_B,
        4n,
        STANDARD,
        REDUCED,
        2,
        true,
        ctx(key(subject), 1_003, ticket),
      ),
    ).rejects.toMatchObject({ name: "TicketBoundError", nameHash: NAME_A })
    // Past the claim, with the name in the stranger's hands, the ticket moves.
    const moved = await policy.getOrCreateTerms(
      NAME_B,
      4n,
      STANDARD,
      REDUCED,
      2,
      true,
      ctx(key(subject), 1_101, ticket),
    )
    expect(moved.reduced).toBe(true)
    expect((await mine())[0].boundNameHash).toBe(NAME_B)
  })

  it("quarantines every ticket it cannot bind, including one whose attribution rows were swept", async () => {
    // Spent long ago: the claim and the reservation are past their grace and get swept.
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, key(subject), 1, "now() - interval '40 days'")
    await policy.checkAndReserve(NAME_A, key(subject), 1n, 0)
    expect(await claims.cleanupExpired()).toBe(1)
    expect(await policy.cleanupExpiredReservations()).toBe(1)
    // Two tickets, one attributable grant: neither can be told apart.
    await store.redeem({ nullifier: TICKET_2, subject: other, owner: other })
    await store.redeem({ nullifier: TICKET_3, subject: other, owner: other })
    await reducedRow(NAME_C, 3)
    await claimed(NAME_C, key(other))
    await pool.query(sql)

    const swept = (await mine())[0]
    expect(swept).toMatchObject({ boundNameHash: null, unreconciled: true })
    expect((await store.ticketsFor(other)).map((t) => [t.boundNameHash, t.unreconciled])).toEqual([
      [null, true],
      [null, true],
    ])
    // A quarantined ticket opens no slot; the old grant stays charged.
    await expect(
      policy.getOrCreateTerms(
        NAME_B,
        5n,
        STANDARD,
        REDUCED,
        5,
        true,
        ctx(key(subject), 1_000, { nullifier: nullifier as Hex, unreconciled: swept.unreconciled }),
      ),
    ).rejects.toMatchObject({ name: "TicketUnreconciledError" })
    const live = await pool.query(
      "SELECT count(*)::int AS n FROM terms_grants WHERE reduced AND retired_at IS NULL",
    )
    expect(live.rows[0].n).toBe(2)
  })

  it("is skipped as a whole on a second run", async () => {
    await pool.query(sql)
    await store.redeem({ nullifier, subject, owner })
    await reducedRow(NAME_A, 1)
    await claimed(NAME_A, key(subject))
    await expect(pool.query(sql)).rejects.toThrow(/already exists/)
    expect((await mine())[0]).toMatchObject({ boundNameHash: null, unreconciled: false })
  })
})
