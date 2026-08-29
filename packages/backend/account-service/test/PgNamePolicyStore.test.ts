import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"

const pool = createPool()
const store = new PgNamePolicyStore(pool)

const NAME = ("0x" + "11".repeat(32)) as Hex
const OTHER_NAME = ("0x" + "22".repeat(32)) as Hex
const buf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")

const NOW = Math.floor(Date.now() / 1000)
const FRESH_DEADLINE = BigInt(NOW + 3600)

beforeEach(async () => {
  await pool.query("TRUNCATE name_reservations")
  await pool.query("TRUNCATE name_blocklist")
  await pool.query("TRUNCATE terms_grants")
})

afterAll(async () => {
  await pool.end()
})

describe("PgNamePolicyStore.reserveName", () => {
  it("claims a fresh name for a first-time key_id", async () => {
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("keeps the hold anchored at the first reserve: a same-key re-sign never extends it", async () => {
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE + 100n, NOW + 1)).kind).toBe(
      "ok",
    )
    const rows = await pool.query("SELECT deadline FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(BigInt(rows.rows[0].deadline)).toBe(FRESH_DEADLINE)
  })

  it("a same-key re-reserve after its own lapse starts a fresh hold", async () => {
    expect((await store.reserveName(NAME, "device-1", BigInt(NOW - 10), NOW - 20)).kind).toBe("ok")
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    const rows = await pool.query("SELECT deadline FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(BigInt(rows.rows[0].deadline)).toBe(FRESH_DEADLINE)
  })

  it("refuses a different key_id while the reservation is live", async () => {
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    expect((await store.reserveName(NAME, "device-2", FRESH_DEADLINE, NOW)).kind).toBe(
      "held-by-other",
    )
    // The original holder is untouched by the refused attempt.
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("lets a new key_id take over once the reservation has lapsed", async () => {
    const lapsedDeadline = BigInt(NOW - 10)
    expect((await store.reserveName(NAME, "device-1", lapsedDeadline, NOW - 20)).kind).toBe("ok")
    expect((await store.reserveName(NAME, "device-2", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-2" }])
  })

  it("does not let a reservation on one name block a different name", async () => {
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("ok")
    expect((await store.reserveName(OTHER_NAME, "device-2", FRESH_DEADLINE, NOW)).kind).toBe("ok")
  })

  it("refuses a blocked name outright, even for the name's own reservation holder", async () => {
    await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect((await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)).kind).toBe("blocked")
  })
})

describe("PgNamePolicyStore.availability", () => {
  it("is available for an unknown name", async () => {
    expect(await store.checkAvailability(NAME, NOW)).toBe("available")
  })

  it("is reserved while any key_id holds a live reservation, available once it lapses", async () => {
    await store.reserveName(NAME, "device-1", FRESH_DEADLINE, NOW)
    expect(await store.checkAvailability(NAME, NOW)).toBe("reserved")
    expect(await store.checkAvailability(NAME, Number(FRESH_DEADLINE) + 1)).toBe("available")
    expect(await store.checkAvailability(OTHER_NAME, NOW)).toBe("available")
  })

  it("is blocked for a blocklisted name, reservation or not", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAvailability(NAME, NOW)).toBe("blocked")
  })
})

describe("PgNamePolicyStore.getOrCreateTerms", () => {
  const nonceA = 111n
  const nonceB = 222n
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 0n, minDeposit: 0n }

  it("quotes the reduced schedule while the cap has room, standard after", async () => {
    expect(await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1)).toEqual({
      nonce: nonceA,
      fee: REDUCED.fee,
      minDeposit: REDUCED.minDeposit,
      reduced: true,
    })
    expect(await store.getOrCreateTerms(OTHER_NAME, nonceB, STANDARD, REDUCED, 1)).toEqual({
      nonce: nonceB,
      fee: STANDARD.fee,
      minDeposit: STANDARD.minDeposit,
      reduced: false,
    })
  })

  it("quotes every name the standard schedule when the cap is 0", async () => {
    const grant = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 0)
    expect(grant).toEqual({
      nonce: nonceA,
      fee: STANDARD.fee,
      minDeposit: STANDARD.minDeposit,
      reduced: false,
    })
  })

  it("persists the FIRST nonce and schedule, and keeps returning them on replay", async () => {
    const first = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1)
    expect(first.reduced).toBe(true)
    // A replay passes a fresh candidate nonce and may even carry a CHANGED schedule config; the
    // durable quote must not move — the signature the client holds binds the original values.
    const replay = await store.getOrCreateTerms(
      NAME,
      nonceB,
      { fee: 9n, minDeposit: 9n },
      { fee: 9n, minDeposit: 9n },
      1,
    )
    expect(replay).toEqual(first)
    const rows = await pool.query("SELECT nonce FROM terms_grants WHERE name_hash = $1", [
      Buffer.from(NAME.slice(2), "hex"),
    ])
    expect(BigInt(rows.rows[0].nonce)).toBe(nonceA)
  })

  it("retries with a fresh nonce when the candidate collides with a DIFFERENT name's row", async () => {
    expect((await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 2)).nonce).toBe(nonceA)
    // OTHER_NAME's first candidate collides with NAME's already-persisted nonce; the unique index
    // catches it and the store retries with a freshly-generated one rather than throwing.
    const result = await store.getOrCreateTerms(OTHER_NAME, nonceA, STANDARD, REDUCED, 2)
    expect(result.nonce).not.toBe(nonceA)
    expect(result.reduced).toBe(true)
  })
})

describe("PgNamePolicyStore.cleanupExpiredReservations", () => {
  it("drops a reservation past deadline + grace, keeps a live one", async () => {
    await pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline, created_at)
       VALUES ($1, 'device-old', $2, now() - interval '2 days')`,
      [buf(NAME), String(NOW - 90_000)],
    )
    await store.reserveName(OTHER_NAME, "device-live", FRESH_DEADLINE, NOW)

    const removed = await store.cleanupExpiredReservations()
    expect(removed).toBe(1)
    const rows = await pool.query("SELECT name_hash FROM name_reservations")
    expect(rows.rows).toEqual([{ name_hash: buf(OTHER_NAME) }])
  })

  it("keeps a row whose deadline lapsed but is younger than the grace window", async () => {
    await pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline, created_at)
       VALUES ($1, 'device-recent', $2, now())`,
      [buf(NAME), String(NOW - 10)],
    )
    expect(await store.cleanupExpiredReservations()).toBe(0)
  })
})
