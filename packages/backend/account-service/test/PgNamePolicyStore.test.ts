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
  await pool.query("TRUNCATE waiver_grants")
})

afterAll(async () => {
  await pool.end()
})

describe("PgNamePolicyStore.checkAndReserve", () => {
  it("claims a fresh name for a first-time key_id", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toBe("ok")
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("lets the SAME key_id refresh its own reservation", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toBe("ok")
    const laterDeadline = FRESH_DEADLINE + 100n
    expect(await store.checkAndReserve(NAME, "device-1", laterDeadline, NOW + 1)).toBe("ok")
    const rows = await pool.query("SELECT deadline FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(BigInt(rows.rows[0].deadline)).toBe(laterDeadline)
  })

  it("refuses a different key_id while the reservation is live", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toBe("ok")
    expect(await store.checkAndReserve(NAME, "device-2", FRESH_DEADLINE, NOW)).toBe("held-by-other")
    // The original holder is untouched by the refused attempt.
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("lets a new key_id take over once the reservation has lapsed", async () => {
    const lapsedDeadline = BigInt(NOW - 10)
    expect(await store.checkAndReserve(NAME, "device-1", lapsedDeadline, NOW - 20)).toBe("ok")
    expect(await store.checkAndReserve(NAME, "device-2", FRESH_DEADLINE, NOW)).toBe("ok")
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-2" }])
  })

  it("does not let a reservation on one name block a different name", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toBe("ok")
    expect(await store.checkAndReserve(OTHER_NAME, "device-2", FRESH_DEADLINE, NOW)).toBe("ok")
  })

  it("refuses a blocked name outright, even for the name's own reservation holder", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toBe("blocked")
  })
})

describe("PgNamePolicyStore.availability", () => {
  it("is available for an unknown name", async () => {
    expect(await store.checkAvailability(NAME, NOW)).toBe("available")
  })

  it("is reserved while any key_id holds a live reservation, available once it lapses", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    expect(await store.checkAvailability(NAME, NOW)).toBe("reserved")
    expect(await store.checkAvailability(NAME, Number(FRESH_DEADLINE) + 1)).toBe("available")
    expect(await store.checkAvailability(OTHER_NAME, NOW)).toBe("available")
  })

  it("is blocked for a blocklisted name, reservation or not", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAvailability(NAME, NOW)).toBe("blocked")
  })
})

describe("PgNamePolicyStore.tryGrantWaiver", () => {
  const nonceA = 111n
  const nonceB = 222n

  it("is cap-reached when max <= 0, without touching the store", async () => {
    expect(await store.tryGrantWaiver(NAME, nonceA, 0)).toEqual({ kind: "cap-reached" })
    const rows = await pool.query("SELECT count(*)::int AS n FROM waiver_grants")
    expect(rows.rows[0].n).toBe(0)
  })

  it("grants the first names up to the cap, then reports cap-reached", async () => {
    expect(await store.tryGrantWaiver(NAME, nonceA, 1)).toEqual({ kind: "eligible", nonce: nonceA })
    expect(await store.tryGrantWaiver(OTHER_NAME, nonceB, 1)).toEqual({ kind: "cap-reached" })
  })

  it("persists the FIRST nonce it was handed and keeps returning that same one on replay", async () => {
    expect(await store.tryGrantWaiver(NAME, nonceA, 1)).toEqual({ kind: "eligible", nonce: nonceA })
    // A replay for the SAME name must not read as capped just because the cap is now met, AND must
    // return the SAME nonce — the caller passes a fresh candidate every time, but a name already
    // granted keeps its original.
    expect(await store.tryGrantWaiver(NAME, nonceB, 1)).toEqual({ kind: "eligible", nonce: nonceA })
    const rows = await pool.query("SELECT nonce FROM waiver_grants WHERE name_hash = $1", [
      Buffer.from(NAME.slice(2), "hex"),
    ])
    expect(BigInt(rows.rows[0].nonce)).toBe(nonceA)
  })

  it("retries with a fresh nonce when the candidate collides with a DIFFERENT name's row", async () => {
    expect(await store.tryGrantWaiver(NAME, nonceA, 2)).toEqual({ kind: "eligible", nonce: nonceA })
    // OTHER_NAME's first candidate collides with NAME's already-persisted nonce; the unique index
    // catches it and the store retries with a freshly-generated one rather than throwing.
    const result = await store.tryGrantWaiver(OTHER_NAME, nonceA, 2)
    expect(result.kind).toBe("eligible")
    expect(result.kind === "eligible" && result.nonce).not.toBe(nonceA)
  })
})

describe("PgNamePolicyStore.cleanupExpiredReservations", () => {
  it("drops a reservation past deadline + grace, keeps a live one", async () => {
    await pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline, created_at)
       VALUES ($1, 'device-old', $2, now() - interval '2 days')`,
      [buf(NAME), String(NOW - 90_000)],
    )
    await store.checkAndReserve(OTHER_NAME, "device-live", FRESH_DEADLINE, NOW)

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
