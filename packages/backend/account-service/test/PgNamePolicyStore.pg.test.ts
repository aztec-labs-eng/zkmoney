import { createHash } from "node:crypto"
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
  await pool.query("TRUNCATE name_grants")
})

afterAll(async () => {
  await pool.end()
})

describe("PgNamePolicyStore.checkAndReserve", () => {
  it("claims a fresh name for a first-time key_id", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("keeps the hold anchored at the first reserve: a same-key re-sign never extends it", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toEqual({
      kind: "ok",
      deadline: FRESH_DEADLINE,
    })
    // The re-sign reports the anchored end, never the one it asked for.
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE + 100n, NOW + 1)).toEqual({
      kind: "ok",
      deadline: FRESH_DEADLINE,
    })
    const rows = await pool.query("SELECT deadline FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(BigInt(rows.rows[0].deadline)).toBe(FRESH_DEADLINE)
  })

  it("a same-key re-reserve after its own lapse starts a fresh hold", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", BigInt(NOW - 10), NOW - 20)).toMatchObject(
      { kind: "ok" },
    )
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
    const rows = await pool.query("SELECT deadline FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(BigInt(rows.rows[0].deadline)).toBe(FRESH_DEADLINE)
  })

  it("refuses a different key_id while the reservation is live", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
    expect(await store.checkAndReserve(NAME, "device-2", FRESH_DEADLINE, NOW)).toEqual({
      kind: "held-by-other",
    })
    // The original holder is untouched by the refused attempt.
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-1" }])
  })

  it("lets a new key_id take over once the reservation has lapsed", async () => {
    const lapsedDeadline = BigInt(NOW - 10)
    expect(await store.checkAndReserve(NAME, "device-1", lapsedDeadline, NOW - 20)).toMatchObject({
      kind: "ok",
    })
    expect(await store.checkAndReserve(NAME, "device-2", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
    const rows = await pool.query("SELECT key_id FROM name_reservations WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ key_id: "device-2" }])
  })

  it("does not let a reservation on one name block a different name", async () => {
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
    expect(await store.checkAndReserve(OTHER_NAME, "device-2", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
  })

  it("refuses a blocked name outright, even for the name's own reservation holder", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toEqual({
      kind: "blocked",
    })
  })
})

describe("PgNamePolicyStore.markIssued / issuedHoldsFor", () => {
  it("lists a held name with its end once its claim is stamped, never a hold only reserved or lapsed", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await store.checkAndReserve(OTHER_NAME, "device-1", FRESH_DEADLINE, NOW)
    expect(await store.issuedHoldsFor("device-1", NOW)).toEqual([])

    await store.markIssued(NAME, "device-1")
    expect(await store.issuedHoldsFor("device-1", NOW)).toEqual([
      { nameHash: NAME, deadline: FRESH_DEADLINE },
    ])
    expect(await store.issuedHoldsFor("device-2", NOW)).toEqual([])
    expect(await store.issuedHoldsFor("device-1", Number(FRESH_DEADLINE) + 1)).toEqual([])
  })

  it("stamps nothing for a key that does not hold the name", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await store.markIssued(NAME, "device-2")
    expect(await store.issuedHoldsFor("device-1", NOW)).toEqual([])
    expect(await store.issuedHoldsFor("device-2", NOW)).toEqual([])
  })

  it("keeps the first stamp through a same-key re-sign, and clears it on a takeover", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await store.markIssued(NAME, "device-1")
    const first = await pool.query("SELECT issued_at FROM name_reservations")
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE + 10n, NOW + 10)
    await store.markIssued(NAME, "device-1")
    expect(await pool.query("SELECT issued_at FROM name_reservations")).toMatchObject({
      rows: first.rows,
    })

    // Lapsed: another key takes the name, and the evidence goes with the old hold.
    const later = Number(FRESH_DEADLINE) + 1
    await store.checkAndReserve(NAME, "device-2", BigInt(later + 3600), later)
    expect(await store.issuedHoldsFor("device-1", later)).toEqual([])
    expect(await store.issuedHoldsFor("device-2", later)).toEqual([])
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

describe("PgNamePolicyStore.getOrCreateTerms", () => {
  const nonceA = 111n
  const nonceB = 222n
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 0n, minDeposit: 0n }

  it("quotes the reduced schedule while the cap has room, standard after", async () => {
    expect(await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1, true)).toEqual({
      nonce: nonceA,
      fee: REDUCED.fee,
      minDeposit: REDUCED.minDeposit,
      reduced: true,
    })
    expect(await store.getOrCreateTerms(OTHER_NAME, nonceB, STANDARD, REDUCED, 1, true)).toEqual({
      nonce: nonceB,
      fee: STANDARD.fee,
      minDeposit: STANDARD.minDeposit,
      reduced: false,
    })
  })

  it("quotes the standard schedule to a caller who has not earned it, cap or no cap", async () => {
    const grant = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 10, false)
    expect(grant).toEqual({
      nonce: nonceA,
      fee: STANDARD.fee,
      minDeposit: STANDARD.minDeposit,
      reduced: false,
    })
  })

  it("upgrades a standard row once the caller earns it, keeping the nonce", async () => {
    const before = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1, false)
    expect(before.reduced).toBe(false)
    const after = await store.getOrCreateTerms(NAME, nonceB, STANDARD, REDUCED, 1, true)
    expect(after).toEqual({
      nonce: nonceA,
      fee: REDUCED.fee,
      minDeposit: REDUCED.minDeposit,
      reduced: true,
    })
  })

  it("never downgrades a reduced row when a later call carries no attestation", async () => {
    const earned = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1, true)
    expect(earned.reduced).toBe(true)
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, REDUCED, 1, false)).toEqual(earned)
  })

  it("lowers a reduced row's minimum to the current reduced schedule, keeping nonce and fee", async () => {
    const older = { fee: 500n, minDeposit: 5_000n }
    const current = { fee: 500n, minDeposit: 4_500n }
    const first = await store.getOrCreateTerms(NAME, nonceA, STANDARD, older, 1, true)
    expect(first).toEqual({ nonce: nonceA, ...older, reduced: true })
    // The row is already reduced, so the lowering does not wait for a fresh attestation.
    const lowered = await store.getOrCreateTerms(NAME, nonceB, STANDARD, current, 1, false)
    expect(lowered).toEqual({ nonce: nonceA, ...current, reduced: true })
    // A higher reduced minimum never raises it back.
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, older, 1, true)).toEqual(lowered)
    // A schedule with another fee lowers only to its total less the persisted fee: 500 + 4_500 already
    // totals 1_000 + 4_000, and a total the fee would exhaust leaves the row alone.
    const otherFee = { fee: 1_000n, minDeposit: 4_000n }
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, otherFee, 1, true)).toEqual(lowered)
    const tiny = { fee: 100n, minDeposit: 300n }
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, tiny, 1, true)).toEqual(lowered)
  })

  it("quotes every name the standard schedule when the cap is 0", async () => {
    const grant = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 0, true)
    expect(grant).toEqual({
      nonce: nonceA,
      fee: STANDARD.fee,
      minDeposit: STANDARD.minDeposit,
      reduced: false,
    })
  })

  it("persists the FIRST nonce and schedule, and keeps returning them on replay", async () => {
    const first = await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 1, true)
    expect(first.reduced).toBe(true)
    // A replay passes a fresh candidate nonce and may even carry a CHANGED schedule config; the
    // durable quote must not move — the signature the client holds binds the original values.
    const replay = await store.getOrCreateTerms(
      NAME,
      nonceB,
      { fee: 9n, minDeposit: 9n },
      { fee: 9n, minDeposit: 9n },
      1,
      true,
    )
    expect(replay).toEqual(first)
    const rows = await pool.query("SELECT nonce FROM terms_grants WHERE name_hash = $1", [
      Buffer.from(NAME.slice(2), "hex"),
    ])
    expect(BigInt(rows.rows[0].nonce)).toBe(nonceA)
  })

  it("retries with a fresh nonce when the candidate collides with a DIFFERENT name's row", async () => {
    expect((await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 2, true)).nonce).toBe(nonceA)
    // OTHER_NAME's first candidate collides with NAME's already-persisted nonce; the unique index
    // catches it and the store retries with a freshly-generated one rather than throwing.
    const result = await store.getOrCreateTerms(OTHER_NAME, nonceA, STANDARD, REDUCED, 2, true)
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

const hashOf = (token: string): Buffer => createHash("sha256").update(token, "utf8").digest()

async function mint(token: string, name: Hex): Promise<void> {
  await pool.query("INSERT INTO name_grants (token_hash, name_hash) VALUES ($1, $2)", [
    hashOf(token),
    buf(name),
  ])
}

describe("PgNamePolicyStore.claimNameGrant", () => {
  it("binds a minted grant to the first identity", async () => {
    await mint("tok", NAME)
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe(true)
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-2")).toBe(false)
    const rows = await pool.query("SELECT used_by FROM name_grants WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ used_by: "device-1" }])
  })

  it("refuses a grant presented against another name, and leaves it unspent", async () => {
    await mint("tok", NAME)
    expect(await store.claimNameGrant(hashOf("tok"), OTHER_NAME, "device-1")).toBe(false)
    // Still good for the name it was minted against: a wrong guess must not burn it.
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe(true)
  })

  it("refuses a token that was never minted", async () => {
    expect(await store.claimNameGrant(hashOf("nope"), NAME, "device-1")).toBe(false)
  })

  it("only one of two simultaneous presentations of the same token wins", async () => {
    await mint("tok", NAME)
    const results = await Promise.all([
      store.claimNameGrant(hashOf("tok"), NAME, "device-1"),
      store.claimNameGrant(hashOf("tok"), NAME, "device-2"),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })
})

describe("PgNamePolicyStore.checkAndReserve under a grant", () => {
  it("reserves a blocked name when the blocklist is waived", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)).toEqual({
      kind: "blocked",
    })
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW, true)).toMatchObject({
      kind: "ok",
    })
  })

  it("still refuses a waived name that another key holds", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW, true)).toMatchObject({
      kind: "ok",
    })
    expect(await store.checkAndReserve(NAME, "device-2", FRESH_DEADLINE, NOW, true)).toEqual({
      kind: "held-by-other",
    })
  })
})
