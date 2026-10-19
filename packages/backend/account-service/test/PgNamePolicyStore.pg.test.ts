import { createHash } from "node:crypto"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import {
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  REGISTRATION_SCHEDULE_DEFAULTS,
  SIPA_SWAP_MAX_SLIPPAGE_BPS,
  registrationFloor,
} from "@obsidion/core/constants"

import { createPool } from "../src/db/pool.js"
import { PgNamePolicyStore, TicketBoundError } from "../src/stores/PgNamePolicyStore.js"
import { PgGoldenTicketStore } from "../src/stores/PgGoldenTicketStore.js"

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
  await pool.query("TRUNCATE terms_grants, golden_tickets, entitlements")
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
    expect(await store.checkAvailability(NAME, NOW)).toEqual({
      status: "available",
      blocked: false,
    })
  })

  it("is reserved while any key_id holds a live reservation, available once it lapses", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    expect(await store.checkAvailability(NAME, NOW)).toEqual({ status: "reserved", blocked: false })
    expect(await store.checkAvailability(NAME, Number(FRESH_DEADLINE) + 1)).toEqual({
      status: "available",
      blocked: false,
    })
    expect(await store.checkAvailability(OTHER_NAME, NOW)).toEqual({
      status: "available",
      blocked: false,
    })
  })

  it("is blocked for a blocklisted name without a live reservation", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAvailability(NAME, NOW)).toEqual({ status: "blocked", blocked: true })
  })

  it("reports both a live reservation and the blocklist", async () => {
    await store.checkAndReserve(NAME, "device-1", FRESH_DEADLINE, NOW)
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [buf(NAME)])
    expect(await store.checkAvailability(NAME, NOW)).toEqual({ status: "reserved", blocked: true })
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
    // totals 1_000 + 4_000. The fee itself never moves — it is committed into the deposit address —
    // so a total the fee already covers takes the minimum to zero and no further.
    const otherFee = { fee: 1_000n, minDeposit: 4_000n }
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, otherFee, 1, true)).toEqual(lowered)
    const tiny = { fee: 100n, minDeposit: 300n }
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, tiny, 1, true)).toEqual({
      nonce: nonceA,
      fee: 500n,
      minDeposit: 0n,
      reduced: true,
    })
  })

  it("lowers an unregistered standard row to the current standard schedule, keeping its nonce", async () => {
    const dai = (cents: bigint) => cents * 10n ** 16n
    // A schedule prod signed before the current one.
    const older = { fee: dai(490n), minDeposit: dai(950n) }
    const current = {
      fee: REGISTRATION_SCHEDULE_DEFAULTS.standard.fee,
      minDeposit: REGISTRATION_SCHEDULE_DEFAULTS.standard.min,
    }
    const lowered = { nonce: nonceA, ...current, reduced: false }
    await store.getOrCreateTerms(NAME, nonceA, older, REDUCED, 1, false)
    expect(await store.getOrCreateTerms(NAME, nonceB, current, REDUCED, 1, false)).toEqual(lowered)
    expect(await store.getOrCreateTerms(NAME, nonceB, older, REDUCED, 1, false)).toEqual(lowered)

    await store.getOrCreateTerms(OTHER_NAME, nonceB, older, REDUCED, 0, true)
    expect(await store.getOrCreateTerms(OTHER_NAME, nonceA, current, REDUCED, 0, true)).toEqual({
      ...lowered,
      nonce: nonceB,
    })

    const ask = REGISTRATION_ASK_DEPOSIT_TOTAL.standard
    const swapped = ask - (ask * SIPA_SWAP_MAX_SLIPPAGE_BPS) / 10_000n
    expect(swapped).toBeGreaterThanOrEqual(
      registrationFloor({ min: lowered.minDeposit, fee: lowered.fee }, dai(10n)),
    )
  })

  it("keeps a registered standard row's fee: the name already paid it", async () => {
    const older = { fee: 5_000n, minDeposit: 10_000n }
    await store.getOrCreateTerms(NAME, nonceA, older, REDUCED, 0, false)
    await pool.query("UPDATE terms_grants SET consumed_at = now() WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(await store.getOrCreateTerms(NAME, nonceB, STANDARD, REDUCED, 0, false)).toMatchObject({
      fee: older.fee,
    })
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
    expect((await store.getOrCreateTerms(NAME, nonceA, STANDARD, REDUCED, 2, true)).nonce).toBe(
      nonceA,
    )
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
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe("operator")
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-2")).toBeUndefined()
    const rows = await pool.query("SELECT used_by FROM name_grants WHERE name_hash = $1", [
      buf(NAME),
    ])
    expect(rows.rows).toEqual([{ used_by: "device-1" }])
  })

  it("refuses a grant presented against another name, and leaves it unspent", async () => {
    await mint("tok", NAME)
    expect(await store.claimNameGrant(hashOf("tok"), OTHER_NAME, "device-1")).toBeUndefined()
    // Still good for the name it was minted against: a wrong guess must not burn it.
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe("operator")
  })

  it("refuses a token that was never minted", async () => {
    expect(await store.claimNameGrant(hashOf("nope"), NAME, "device-1")).toBeUndefined()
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

describe("PgNamePolicyStore drawn grants", () => {
  const soon = new Date(Date.now() + 60_000)
  const past = new Date(Date.now() - 60_000)

  it("mints one live grant per name, and again once the last one is revoked", async () => {
    expect(await store.mintDrawnGrant(hashOf("a"), NAME, soon, NOW)).toBe(true)
    expect(await store.mintDrawnGrant(hashOf("b"), NAME, soon, NOW)).toBe(false)
    await mint("op", OTHER_NAME)
    expect(await store.mintDrawnGrant(hashOf("c"), OTHER_NAME, soon, NOW)).toBe(false)
    await pool.query("UPDATE name_grants SET revoked_at = now() WHERE name_hash = $1", [buf(NAME)])
    expect(await store.mintDrawnGrant(hashOf("b"), NAME, soon, NOW)).toBe(true)
  })

  it("binds as drawn, while an unspent draw past its expiry no longer binds", async () => {
    await store.mintDrawnGrant(hashOf("live"), NAME, soon, NOW)
    await store.mintDrawnGrant(hashOf("stale"), OTHER_NAME, past, NOW)
    expect(await store.claimNameGrant(hashOf("live"), NAME, "device-1")).toBe("drawn")
    expect(await store.claimNameGrant(hashOf("stale"), OTHER_NAME, "device-1")).toBeUndefined()
    expect(await store.checkAvailability(OTHER_NAME, NOW, hashOf("stale"))).toMatchObject({
      grantValid: false,
    })
  })

  it("keeps a spent draw binding past its expiry, for its identity only", async () => {
    await store.mintDrawnGrant(hashOf("tok"), NAME, soon, NOW)
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe("drawn")
    await pool.query("UPDATE name_grants SET expires_at = $1", [past])
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-1")).toBe("drawn")
    expect(await store.claimNameGrant(hashOf("tok"), NAME, "device-2")).toBeUndefined()
  })

  it("holds a live draw against every key but the one that spent it", async () => {
    await store.mintDrawnGrant(hashOf("tok"), NAME, soon, NOW)
    await store.mintDrawnGrant(hashOf("stale"), OTHER_NAME, past, NOW)
    const reserve = (key: string) => store.checkAndReserve(NAME, key, FRESH_DEADLINE, NOW)
    expect(await reserve("typed")).toEqual({ kind: "held-by-other" })
    await store.claimNameGrant(hashOf("tok"), NAME, "drawer")
    expect(await reserve("typed")).toEqual({ kind: "held-by-other" })
    expect(await reserve("drawer")).toMatchObject({ kind: "ok" })
    expect(await store.checkAndReserve(OTHER_NAME, "typed", FRESH_DEADLINE, NOW)).toMatchObject({
      kind: "ok",
    })
  })

  it("never mints a draw for a reserved name", async () => {
    await store.checkAndReserve(NAME, "typed", FRESH_DEADLINE, NOW)
    expect(await store.mintDrawnGrant(hashOf("tok"), NAME, soon, NOW)).toBe(false)
  })

  it("never lets a concurrent draw and reservation of one name both succeed", async () => {
    for (let i = 0; i < 25; i++) {
      await pool.query("TRUNCATE name_grants, name_reservations")
      const [minted, reserved] = await Promise.all([
        store.mintDrawnGrant(hashOf(`tok-${i}`), NAME, soon, NOW),
        store.checkAndReserve(NAME, "typed", FRESH_DEADLINE, NOW),
      ])
      expect(minted && reserved.kind === "ok").toBe(false)
    }
  })

  it("shows a live draw reserved, except to its own token", async () => {
    await store.mintDrawnGrant(hashOf("tok"), NAME, soon, NOW)
    expect(await store.checkAvailability(NAME, NOW)).toMatchObject({ status: "reserved" })
    expect(await store.checkAvailability(NAME, NOW, hashOf("tok"))).toMatchObject({
      status: "available",
      grantValid: true,
    })
  })

  it("deletes expired unspent draws only, so the name mints again", async () => {
    await store.mintDrawnGrant(hashOf("stale"), NAME, past, NOW)
    await store.mintDrawnGrant(hashOf("live"), OTHER_NAME, soon, NOW)
    const spent = ("0x" + "33".repeat(32)) as Hex
    await store.mintDrawnGrant(hashOf("spent"), spent, soon, NOW)
    await store.claimNameGrant(hashOf("spent"), spent, "device-1")
    await pool.query("UPDATE name_grants SET expires_at = $1 WHERE token_hash = $2", [
      past,
      hashOf("spent"),
    ])
    expect(await store.deleteExpiredDrawnGrants()).toBe(1)
    expect((await pool.query("SELECT 1 FROM name_grants")).rowCount).toBe(2)
    expect(await store.mintDrawnGrant(hashOf("again"), NAME, soon, NOW)).toBe(true)
  })
})

describe("PgNamePolicyStore.getOrCreateTerms — drawn names", () => {
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 500n, minDeposit: 4_400n }

  it("prices a drawn name reduced with the cap closed, and spends none of it", async () => {
    expect(
      await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 0, false, undefined, true),
    ).toEqual({
      nonce: 1n,
      fee: REDUCED.fee,
      minDeposit: REDUCED.minDeposit,
      reduced: true,
      drawn: true,
    })
    // One earned slot, still open after the drawn name.
    expect(await store.getOrCreateTerms(OTHER_NAME, 2n, STANDARD, REDUCED, 1, true)).toMatchObject({
      reduced: true,
    })
  })

  it("upgrades a standard row to drawn, keeping the nonce, and keeps it on a plain re-sign", async () => {
    expect((await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 0, false)).reduced).toBe(
      false,
    )
    const drawn = await store.getOrCreateTerms(
      NAME,
      2n,
      STANDARD,
      REDUCED,
      0,
      false,
      undefined,
      true,
    )
    expect(drawn).toEqual({
      nonce: 1n,
      fee: REDUCED.fee,
      minDeposit: REDUCED.minDeposit,
      reduced: true,
      drawn: true,
    })
    expect(await store.getOrCreateTerms(NAME, 3n, STANDARD, REDUCED, 0, false)).toEqual(drawn)
  })

  it("moves an earned row out of the cap once it is drawn", async () => {
    expect((await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 1, true)).reduced).toBe(true)
    expect(
      await store.getOrCreateTerms(NAME, 2n, STANDARD, REDUCED, 1, false, undefined, true),
    ).toMatchObject({ nonce: 1n, reduced: true, drawn: true })
    const other = await store.getOrCreateTerms(OTHER_NAME, 3n, STANDARD, REDUCED, 1, true)
    expect(other.reduced).toBe(true)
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

describe("PgNamePolicyStore.getOrCreateTerms — the reduced cap under load", () => {
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 500n, minDeposit: 0n }
  const name = (i: number): Hex => `0x${(i + 0x100).toString(16).padStart(64, "0")}`

  it("issues exactly one reduced grant to 12 concurrent signs for distinct names", async () => {
    // One slot already spent; the cap leaves room for exactly one more.
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 2, true)
    const grants = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        store.getOrCreateTerms(name(i), BigInt(1_000 + i), STANDARD, REDUCED, 2, true),
      ),
    )
    expect(grants.filter((g) => g.reduced)).toHaveLength(1)
    expect(grants.filter((g) => !g.reduced)).toHaveLength(11)
    const live = await pool.query(
      "SELECT count(*)::int AS n FROM terms_grants WHERE reduced AND retired_at IS NULL",
    )
    expect(live.rows[0].n).toBe(2)
  })
})

describe("PgNamePolicyStore.getOrCreateTerms — golden ticket binding", () => {
  const tickets = new PgGoldenTicketStore(pool)
  const STANDARD = { fee: 1_000n, minDeposit: 10_000n }
  const REDUCED = { fee: 500n, minDeposit: 0n }
  const TICKET = ("0x" + "aa".repeat(32)) as Hex
  const TICKET_2 = ("0x" + "bb".repeat(32)) as Hex
  const SUBJECT = "0x" + "cd".repeat(20)
  const OWNER = ("0x" + "44".repeat(20)) as Address
  const DAY = 86_400
  const HOLD = 7 * DAY

  // The chain shows every terms nonce unspent unless a test says otherwise.
  const unspent = async () => false
  const ctx = (
    over: Partial<{
      deadline: bigint
      nowSeconds: number
      keyId: string
      termsConsumed: (nonce: bigint) => Promise<boolean>
    }> = {},
  ) => ({
    deadline: FRESH_DEADLINE,
    nowSeconds: NOW,
    keyId: "device-1",
    termsConsumed: unspent,
    ...over,
  })
  const withTicket = (nullifier: Hex, over = {}) => ({
    ...ctx(over),
    ticket: { nullifier, userAddress: OWNER },
  })

  async function redeem(nullifier: Hex, subject = SUBJECT): Promise<void> {
    await pool.query("INSERT INTO golden_tickets (nullifier, subject, owner) VALUES ($1, $2, $2)", [
      buf(nullifier),
      subject,
    ])
  }
  const row = async (name: Hex) =>
    (
      await pool.query(
        `SELECT nonce, reduced, ticket_nullifier, retired_at, consumed_at, last_deadline
           FROM terms_grants WHERE name_hash = $1`,
        [buf(name)],
      )
    ).rows[0]
  const liveReduced = async (): Promise<number> =>
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM terms_grants WHERE reduced AND retired_at IS NULL",
      )
    ).rows[0].n

  beforeEach(async () => {
    await redeem(TICKET)
  })

  it("binds the ticket to the reduced grant and records the account it bound to", async () => {
    const grant = await store.getOrCreateTerms(
      NAME,
      1n,
      STANDARD,
      REDUCED,
      5,
      true,
      withTicket(TICKET),
    )
    expect(grant).toEqual({ nonce: 1n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true })
    const r = await row(NAME)
    expect(r.ticket_nullifier).toEqual(buf(TICKET))
    expect(r.retired_at).toBeNull()
    expect(BigInt(r.last_deadline)).toBe(FRESH_DEADLINE)
    expect(await tickets.ticketsFor(SUBJECT)).toEqual([
      {
        nullifier: TICKET,
        userAddress: OWNER,
        boundNameHash: NAME,
        boundDeadline: FRESH_DEADLINE,
      },
    ])
  })

  it("keeps the first bound account when a later bind names another", async () => {
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    const later = {
      ...ctx({ deadline: FRESH_DEADLINE + 10n }),
      ticket: { nullifier: TICKET, userAddress: ("0x" + "55".repeat(20)) as Address },
    }
    await store.getOrCreateTerms(NAME, 2n, STANDARD, REDUCED, 5, true, later)
    expect((await tickets.ticketsFor(SUBJECT))[0].userAddress).toBe(OWNER)
  })

  it("re-signs the bound name idempotently, refreshing the deadline and spending no capacity", async () => {
    const first = await store.getOrCreateTerms(
      NAME,
      1n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET),
    )
    const again = await store.getOrCreateTerms(
      NAME,
      2n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET, { deadline: FRESH_DEADLINE + 100n, nowSeconds: NOW + 100 }),
    )
    expect(again).toEqual(first)
    expect(BigInt((await row(NAME)).last_deadline)).toBe(FRESH_DEADLINE + 100n)
    expect(await liveReduced()).toBe(1)
  })

  it("never lets one ticket hold two live grants", async () => {
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    await expect(
      store.getOrCreateTerms(OTHER_NAME, 2n, STANDARD, REDUCED, 5, true, withTicket(TICKET)),
    ).rejects.toMatchObject({ name: "TicketBoundError", nullifier: TICKET, nameHash: NAME })
    // Nothing was written for the refused name, and the bound one is untouched.
    expect(await row(OTHER_NAME)).toBeUndefined()
    expect((await row(NAME)).retired_at).toBeNull()
    expect(await liveReduced()).toBe(1)
  })

  it("refuses to move the ticket while its claim is live, or while its holder still holds the name", async () => {
    await store.checkAndReserve(NAME, "device-1", BigInt(NOW + HOLD), NOW)
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))

    // Claim lapsed, but device-1 still holds NAME's reservation.
    const afterClaim = { nowSeconds: NOW + 3601, deadline: BigInt(NOW + 3601 + 3600) }
    let caught: unknown
    try {
      await store.getOrCreateTerms(
        OTHER_NAME,
        2n,
        STANDARD,
        REDUCED,
        5,
        true,
        withTicket(TICKET, afterClaim),
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(TicketBoundError)
    expect(await liveReduced()).toBe(1)
  })

  it("retires the bound grant and rebinds once the claim lapsed and the reservation lapsed", async () => {
    await store.checkAndReserve(NAME, "device-1", BigInt(NOW + HOLD), NOW)
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 1, true, withTicket(TICKET))

    const later = { nowSeconds: NOW + HOLD + 1, deadline: BigInt(NOW + HOLD + 3601) }
    const moved = await store.getOrCreateTerms(
      OTHER_NAME,
      2n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET, later),
    )
    // The cap is 1 and the retired grant no longer counts, so the rebind fits.
    expect(moved).toEqual({ nonce: 2n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true })
    expect((await row(NAME)).retired_at).not.toBeNull()
    expect((await row(OTHER_NAME)).ticket_nullifier).toEqual(buf(TICKET))
    expect(await liveReduced()).toBe(1)
    expect((await tickets.ticketsFor(SUBJECT))[0].boundNameHash).toBe(OTHER_NAME)
  })

  it("rebinds once the claim lapsed and another key took the name over", async () => {
    await store.checkAndReserve(NAME, "device-1", BigInt(NOW - 10), NOW - 20)
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    await store.checkAndReserve(NAME, "device-2", BigInt(NOW + HOLD), NOW)

    const afterClaim = { nowSeconds: NOW + 3601, deadline: BigInt(NOW + 3601 + 3600) }
    const moved = await store.getOrCreateTerms(
      OTHER_NAME,
      2n,
      STANDARD,
      REDUCED,
      5,
      true,
      withTicket(TICKET, afterClaim),
    )
    expect(moved.reduced).toBe(true)
    expect((await row(NAME)).retired_at).not.toBeNull()
  })

  it("re-prices a retired row on its next sign, keeping the nonce", async () => {
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    const later = { nowSeconds: NOW + HOLD + 1, deadline: BigInt(NOW + HOLD + 3601) }
    await store.getOrCreateTerms(
      OTHER_NAME,
      2n,
      STANDARD,
      REDUCED,
      5,
      true,
      withTicket(TICKET, later),
    )

    const repriced = await store.getOrCreateTerms(NAME, 3n, STANDARD, REDUCED, 5, false, ctx(later))
    expect(repriced).toEqual({ nonce: 1n, fee: 1_000n, minDeposit: 10_000n, reduced: false })
    const r = await row(NAME)
    expect(r.retired_at).toBeNull()
    expect(r.ticket_nullifier).toBeNull()
  })

  it("re-prices a name whose bound claim lapsed for a new holder without that ticket", async () => {
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))

    // Still inside the bound claim: the new holder waits.
    await expect(
      store.getOrCreateTerms(
        NAME,
        2n,
        STANDARD,
        REDUCED,
        5,
        false,
        ctx({ keyId: "device-2", nowSeconds: NOW + 10 }),
      ),
    ).rejects.toBeInstanceOf(TicketBoundError)

    const later = ctx({ keyId: "device-2", nowSeconds: NOW + 3601, deadline: BigInt(NOW + 7200) })
    const taken = await store.getOrCreateTerms(NAME, 2n, STANDARD, REDUCED, 5, false, later)
    expect(taken).toEqual({ nonce: 1n, fee: 1_000n, minDeposit: 10_000n, reduced: false })
    // The ticket is free again for its holder.
    expect((await tickets.ticketsFor(SUBJECT))[0].boundNameHash).toBeNull()
    expect(await liveReduced()).toBe(0)
  })

  it("binds no ticket to a drawn row, and keeps its minimum", async () => {
    const earned = { fee: 500n, minDeposit: 4_400n }
    const drawn = await store.getOrCreateTerms(NAME, 1n, STANDARD, earned, 5, false, ctx(), true)
    expect(
      await store.getOrCreateTerms(NAME, 2n, STANDARD, REDUCED, 5, true, withTicket(TICKET)),
    ).toEqual(drawn)
    expect((await row(NAME)).ticket_nullifier).toBeNull()
  })

  it("takes over an unbound reduced row the subject earned without a ticket", async () => {
    const earned = await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, ctx())
    expect(earned.reduced).toBe(true)
    expect((await row(NAME)).ticket_nullifier).toBeNull()
    expect(
      await store.getOrCreateTerms(NAME, 2n, STANDARD, REDUCED, 5, true, withTicket(TICKET)),
    ).toEqual({ ...earned, ticket: true })
    expect((await row(NAME)).ticket_nullifier).toEqual(buf(TICKET))
    expect(await liveReduced()).toBe(1)
  })

  it("re-prices an earned row to the ticket's schedule as it binds: the fee stays committed, the minimum drops to the ticket's", async () => {
    // The earned schedule asks a minimum on top of the fee; the ticket asks none.
    const EARNED = { fee: 500n, minDeposit: 4_400n }
    const earned = await store.getOrCreateTerms(NAME, 1n, STANDARD, EARNED, 5, true, ctx())
    expect(earned).toEqual({ nonce: 1n, ...EARNED, reduced: true })
    const bound = await store.getOrCreateTerms(
      NAME,
      2n,
      STANDARD,
      REDUCED,
      5,
      true,
      withTicket(TICKET),
    )
    expect(bound).toEqual({ nonce: 1n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true })
    expect((await row(NAME)).ticket_nullifier).toEqual(buf(TICKET))
    // A renewal on the earned schedule never raises the bound row back.
    expect(
      await store.getOrCreateTerms(NAME, 3n, STANDARD, EARNED, 5, true, withTicket(TICKET)),
    ).toEqual(bound)
    expect(await liveReduced()).toBe(1)
  })

  it("keeps the committed fee when the ticket's schedule carries another, and lowers the minimum by the difference", async () => {
    const EARNED = { fee: 500n, minDeposit: 4_400n }
    await store.getOrCreateTerms(NAME, 1n, STANDARD, EARNED, 5, true, ctx())
    // A ticket fee above the row's: the row asks the ticket's total less its own fee.
    const dearer = { fee: 600n, minDeposit: 100n }
    expect(
      await store.getOrCreateTerms(NAME, 2n, STANDARD, dearer, 5, true, withTicket(TICKET)),
    ).toEqual({ nonce: 1n, fee: 500n, minDeposit: 200n, reduced: true, ticket: true })
    await redeem(TICKET_2, "0x" + "ef".repeat(20))
    await store.getOrCreateTerms(
      OTHER_NAME,
      4n,
      STANDARD,
      EARNED,
      5,
      true,
      ctx({ keyId: "device-2" }),
    )
    // A ticket fee below the row's: the minimum floors at zero, the committed fee stands.
    const cheaper = { fee: 300n, minDeposit: 0n }
    expect(
      await store.getOrCreateTerms(
        OTHER_NAME,
        5n,
        STANDARD,
        cheaper,
        5,
        true,
        withTicket(TICKET_2, { keyId: "device-2" }),
      ),
    ).toEqual({ nonce: 4n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true })
  })

  it("leaves the ticket unbound when the cap is full, and quotes the standard schedule", async () => {
    const grant = await store.getOrCreateTerms(
      NAME,
      1n,
      STANDARD,
      REDUCED,
      0,
      true,
      withTicket(TICKET),
    )
    expect(grant.reduced).toBe(false)
    expect((await row(NAME)).ticket_nullifier).toBeNull()
    expect((await tickets.ticketsFor(SUBJECT))[0].boundNameHash).toBeNull()
  })

  it("moves a name from one ticket to another only after its claim lapsed", async () => {
    await redeem(TICKET_2, "0x" + "ef".repeat(20))
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    await expect(
      store.getOrCreateTerms(
        NAME,
        2n,
        STANDARD,
        REDUCED,
        5,
        true,
        withTicket(TICKET_2, { keyId: "device-2" }),
      ),
    ).rejects.toMatchObject({ name: "TicketBoundError", nullifier: TICKET, nameHash: NAME })

    const later = { keyId: "device-2", nowSeconds: NOW + 3601, deadline: BigInt(NOW + 7200) }
    const moved = await store.getOrCreateTerms(
      NAME,
      2n,
      STANDARD,
      REDUCED,
      5,
      true,
      withTicket(TICKET_2, later),
    )
    expect(moved).toEqual({ nonce: 1n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true })
    expect((await row(NAME)).ticket_nullifier).toEqual(buf(TICKET_2))
    expect(await liveReduced()).toBe(1)
  })

  it("keeps a registered grant charged: the ticket cannot move once the chain burned its nonce", async () => {
    await store.checkAndReserve(NAME, "device-1", BigInt(NOW + HOLD), NOW)
    const first = await store.getOrCreateTerms(
      NAME,
      1n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET),
    )
    const burned = async (nonce: bigint) => nonce === first.nonce

    const later = { nowSeconds: NOW + HOLD + 1, deadline: BigInt(NOW + HOLD + 3601) }
    await expect(
      store.getOrCreateTerms(
        OTHER_NAME,
        2n,
        STANDARD,
        REDUCED,
        1,
        true,
        withTicket(TICKET, { ...later, termsConsumed: burned }),
      ),
    ).rejects.toMatchObject({ name: "TicketBoundError", nameHash: NAME })
    const kept = await row(NAME)
    expect(kept.retired_at).toBeNull()
    expect(kept.consumed_at).not.toBeNull()
    expect(await liveReduced()).toBe(1)
    // Stamped: the chain is not asked again, and a second ticket finds the cap full.
    await redeem(TICKET_2, "0x" + "ef".repeat(20))
    const second = await store.getOrCreateTerms(
      OTHER_NAME,
      2n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET_2, { ...later, keyId: "device-2", termsConsumed: unspent }),
    )
    expect(second.reduced).toBe(false)
  })

  it("keeps a registered grant charged when a stranger signs the lapsed name", async () => {
    await store.checkAndReserve(NAME, "device-1", BigInt(NOW + 100), NOW)
    const first = await store.getOrCreateTerms(
      NAME,
      1n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET),
    )
    const burned = async (nonce: bigint) => nonce === first.nonce

    const later = { keyId: "device-2", nowSeconds: NOW + 3601, deadline: BigInt(NOW + 7200) }
    await store.checkAndReserve(NAME, "device-2", BigInt(NOW + 7200), NOW + 3601)
    await expect(
      store.getOrCreateTerms(
        NAME,
        2n,
        STANDARD,
        REDUCED,
        1,
        false,
        ctx({ ...later, termsConsumed: burned }),
      ),
    ).rejects.toMatchObject({ name: "NameRegisteredError", nameHash: NAME })
    expect((await row(NAME)).retired_at).toBeNull()
    expect(await liveReduced()).toBe(1)

    await redeem(TICKET_2, "0x" + "ef".repeat(20))
    const second = await store.getOrCreateTerms(
      OTHER_NAME,
      3n,
      STANDARD,
      REDUCED,
      1,
      true,
      withTicket(TICKET_2, {
        keyId: "device-3",
        nowSeconds: NOW + 3602,
        deadline: BigInt(NOW + 7202),
      }),
    )
    expect(second.reduced).toBe(false)
  })

  it("never releases a lapsed grant without a chain read", async () => {
    await store.getOrCreateTerms(NAME, 1n, STANDARD, REDUCED, 5, true, withTicket(TICKET))
    const later = { nowSeconds: NOW + 3601, deadline: BigInt(NOW + 7200), termsConsumed: undefined }
    await expect(
      store.getOrCreateTerms(OTHER_NAME, 2n, STANDARD, REDUCED, 5, true, withTicket(TICKET, later)),
    ).rejects.toMatchObject({ name: "TicketBoundError", nameHash: NAME })
    await expect(
      store.getOrCreateTerms(
        NAME,
        3n,
        STANDARD,
        REDUCED,
        5,
        false,
        ctx({ ...later, keyId: "device-2" }),
      ),
    ).rejects.toMatchObject({ name: "NameRegisteredError" })
    const kept = await row(NAME)
    expect(kept.retired_at).toBeNull()
    expect(kept.consumed_at).toBeNull()
  })

  it("a burst of registered-name refusals at pool capacity holds one connection each", async () => {
    const names: Hex[] = []
    for (let i = 0; i < 10; i++) {
      const nullifier = ("0x" + (i + 1).toString(16).padStart(64, "0")) as Hex
      const subject = "0x" + (i + 1).toString(16).padStart(40, "0")
      const name = ("0x" + (i + 101).toString(16).padStart(64, "0")) as Hex
      names.push(name)
      await redeem(nullifier, subject)
      await store.getOrCreateTerms(
        name,
        BigInt(i + 1),
        STANDARD,
        REDUCED,
        10,
        true,
        withTicket(nullifier),
      )
    }
    // Every read parks until all ten signs hold a connection and wait on the chain.
    let entered = 0
    let release = (): void => {}
    const barrier = new Promise<void>((resolve) => (release = resolve))
    const burned = async () => {
      if (++entered === names.length) release()
      await barrier
      return true
    }
    const later = { keyId: "device-2", nowSeconds: NOW + 3601, deadline: BigInt(NOW + 7200) }
    const outcomes = await Promise.allSettled(
      names.map((name, i) =>
        store.getOrCreateTerms(
          name,
          BigInt(i + 50),
          STANDARD,
          REDUCED,
          10,
          false,
          ctx({ ...later, termsConsumed: burned }),
        ),
      ),
    )
    expect(
      outcomes.map((o) => (o.status === "rejected" ? (o.reason as Error).name : "ok")),
    ).toEqual(Array(names.length).fill("NameRegisteredError"))
    const stamped = await pool.query(
      "SELECT count(*)::int AS n FROM terms_grants WHERE consumed_at IS NOT NULL AND retired_at IS NULL",
    )
    expect(stamped.rows[0].n).toBe(names.length)
  })
})
