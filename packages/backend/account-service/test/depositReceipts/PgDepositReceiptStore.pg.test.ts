import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgDepositReceiptStore } from "../../src/depositReceipts/PgDepositReceiptStore.js"

const VALIDITY = 3_600
const MIN_LEFT = 900
const HOLD = 7_200
const T0 = 2_000_000_000

const pool = createPool()
const storeOf = (limit: number) => new PgDepositReceiptStore(pool, { limit, holdSeconds: HOLD })
const name = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`

/** Asks for the receipt of name `n`, whose claim has nonce `n` unless told otherwise. */
const open = (
  store: PgDepositReceiptStore,
  n: number,
  nowSeconds = T0,
  claimNonce: bigint = BigInt(n),
) =>
  store.open({
    nameHash: name(n),
    claimNonce,
    nowSeconds,
    validitySeconds: VALIDITY,
    minLeftSeconds: MIN_LEFT,
  })

/** Marks landed what a registration of `names` closes at `nowSeconds`. */
async function land(store: PgDepositReceiptStore, names: number[], nowSeconds: number) {
  const registered = new Set(names.map(name))
  const waiting = await store.awaitingLanding(nowSeconds)
  await store.markLanded(waiting.filter((receipt) => registered.has(receipt.nameHash)))
}

beforeEach(async () => {
  await pool.query("TRUNCATE deposit_receipts")
})

afterAll(async () => {
  await pool.end()
})

describe("PgDepositReceiptStore.open", () => {
  it("hands a claim its receipt again while enough of it is left, then a new one once it ends", async () => {
    const store = storeOf(5)
    const ends = T0 + VALIDITY
    const first = { kind: "open", validUntil: BigInt(ends) }
    expect(await open(store, 1)).toEqual(first)
    expect(await open(store, 1, ends - MIN_LEFT)).toEqual(first)
    expect(await open(store, 1, ends - MIN_LEFT + 1)).toEqual({ kind: "held", until: BigInt(ends) })
    expect(await open(store, 1, ends)).toEqual({
      kind: "open",
      validUntil: BigInt(ends + VALIDITY),
    })
  })

  it("makes another claim of the name wait until the first claim's receipt ends", async () => {
    const store = storeOf(5)
    await open(store, 1, T0, 10n)
    const until = BigInt(T0 + VALIDITY)
    expect(await open(store, 1, T0 + VALIDITY - 1, 11n)).toEqual({ kind: "held", until })
    expect(await open(store, 1, T0 + VALIDITY, 11n)).toMatchObject({ kind: "open" })
  })

  it("makes a name wait longer for each further receipt", async () => {
    const store = new PgDepositReceiptStore(pool, { limit: 20, holdSeconds: 24 * VALIDITY })
    const hour = (n: number) => T0 + n * VALIDITY
    for (const [opens, nextFrom] of [
      [0, 1],
      [1, 3],
      [3, 7],
      [7, 15],
    ] as const) {
      expect(await open(store, 1, hour(opens))).toMatchObject({ kind: "open" })
      const until = BigInt(hour(nextFrom))
      expect(await open(store, 1, hour(nextFrom) - 1)).toEqual({ kind: "held", until })
    }
  })

  it("never lets one deposit take more than a few places", async () => {
    const holdSeconds = 24 * VALIDITY
    const store = new PgDepositReceiptStore(pool, { limit: 20, holdSeconds })
    let most = 0
    for (let now = T0; now < T0 + 96 * VALIDITY; now += VALIDITY) {
      await open(store, 1, now)
      const { rows } = await pool.query(
        "SELECT count(*)::int AS places FROM deposit_receipts WHERE valid_until > $1",
        [now - holdSeconds],
      )
      most = Math.max(most, (rows[0] as { places: number }).places)
    }
    expect(most).toBe(5)
  })

  it("refuses a receipt over the cap, and opens one again once a hold has passed", async () => {
    const store = storeOf(2)
    await open(store, 1)
    await open(store, 2, T0 + 10)
    expect(await open(store, 3, T0 + 20)).toEqual({ kind: "full" })
    // The claims that hold the two places still get their receipts.
    expect(await open(store, 1, T0 + 20)).toMatchObject({ kind: "open" })

    const firstHoldEnds = T0 + VALIDITY + HOLD
    expect(await open(store, 3, firstHoldEnds - 1)).toEqual({ kind: "full" })
    expect(await open(store, 3, firstHoldEnds)).toMatchObject({ kind: "open" })
    expect(await open(store, 4, firstHoldEnds)).toEqual({ kind: "full" })
  })

  it("never opens more than the cap to concurrent sign-ups", async () => {
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => open(storeOf(3), n)))
    expect(results.map((result) => result.kind).sort()).toEqual([
      "full",
      "full",
      "full",
      "open",
      "open",
      "open",
    ])
  })

  it("opens none under a cap of zero", async () => {
    expect(await open(storeOf(0), 1)).toEqual({ kind: "full" })
  })
})

describe("PgDepositReceiptStore.markLanded", () => {
  it("frees the place of a sign-up that registered", async () => {
    const store = storeOf(2)
    await open(store, 1)
    await open(store, 2)
    await land(store, [1], T0 + 60)
    expect(await store.awaitingLanding(T0 + 60)).toEqual([
      { nameHash: name(2), claimNonce: 2n, validUntil: BigInt(T0 + VALIDITY) },
    ])
    expect(await open(store, 3, T0 + 60)).toMatchObject({ kind: "open" })
    expect(await open(store, 4, T0 + 60)).toEqual({ kind: "full" })
  })

  it("keeps the older receipts of a registered name, whose sweeps may still hold a lock", async () => {
    const store = storeOf(2)
    const second = T0 + VALIDITY
    await open(store, 1)
    await open(store, 1, second)
    await land(store, [1], second + 60)
    // A second look must not take the older one for the name's newest.
    await land(store, [1], second + 60)
    expect(await store.awaitingLanding(second + 60)).toEqual([])
    expect(await open(store, 2, second + 60)).toMatchObject({ kind: "open" })
    expect(await open(store, 3, second + 60)).toEqual({ kind: "full" })
  })
})

describe("PgDepositReceiptStore.cleanupExpired", () => {
  const DAY = 86_400

  /** A receipt that expired `expired` seconds ago in a row written `written` seconds ago. */
  async function insert(n: number, expired: number, written: number) {
    await pool.query(
      `INSERT INTO deposit_receipts (claim_nonce, valid_until, name_hash, created_at)
       VALUES ($1, EXTRACT(EPOCH FROM now())::bigint - $2, $3, now() - make_interval(secs => $4))`,
      [n, expired, Buffer.from(name(n).slice(2), "hex"), written],
    )
  }

  it("deletes a receipt a day past its hold, and none that a lagging L1 clock dated early", async () => {
    const past = HOLD + DAY + 60
    await insert(1, past, past + VALIDITY)
    await insert(2, HOLD + 60, HOLD + 60 + VALIDITY)
    await insert(3, past, 60)
    expect(await storeOf(5).cleanupExpired()).toBe(1)
    const { rows } = await pool.query("SELECT claim_nonce FROM deposit_receipts ORDER BY 1")
    expect(rows).toEqual([{ claim_nonce: "2" }, { claim_nonce: "3" }])
  })
})
