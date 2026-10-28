import { afterAll, beforeEach, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { PgInviteStore } from "../../src/invites/PgInviteStore.js"
import { runInviteCreditPass } from "../../src/invites/creditPass.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { TEST_PEPPER } from "../harness/config.js"

const pool = createPool()
const store = new PgInviteStore(pool, new IdentityHasher(TEST_PEPPER))
const [inviterA, inviterB, friend, second] = ["0xa1", "0xb1", "0xf1", "0xf2"]
const named = new Set<string>()
const pass = () => runInviteCreditPass(store, async (subject) => named.has(subject))
const entitlements = () => pool.query("SELECT subject, camp FROM entitlements").then((r) => r.rows)

beforeEach(async () => {
  named.clear()
  await pool.query("TRUNCATE invite_codes, referrals, entitlements")
})
afterAll(() => pool.end())

it("credits the first inviter once when the invitee registers a name", async () => {
  const codeA = await store.codeFor(inviterA)
  const codeB = await store.codeFor(inviterB)
  await store.attribute(friend, codeA)
  await store.attribute(friend, codeB)
  expect(await pass()).toBe(0)

  named.add(friend)
  expect(await pass()).toBe(1)
  expect(await pass()).toBe(0)
  expect(await entitlements()).toEqual([{ subject: inviterA, camp: "invites" }])
  expect(await store.statusFor(inviterA)).toEqual({ pending: 0, credited: 1 })
  expect(await store.statusFor(inviterB)).toEqual({ pending: 0, credited: 0 })
  expect(await store.attribute(friend, codeB)).toBe(false)
  const { rows } = await pool.query("SELECT invited_subject FROM referrals")
  expect(rows.map((r) => r.invited_subject)).not.toContain(friend)

  await store.attribute(second, codeA)
  named.add(second)
  expect(await pass()).toBe(1)
  expect(await entitlements()).toHaveLength(1)
})

it("deletes pending referrals older than 30 days", async () => {
  const code = await store.codeFor(inviterA)
  await store.attribute(friend, code)
  await store.attribute(second, code)
  await pool.query(
    `UPDATE referrals SET attributed_at = now() - interval '31 days' WHERE invited_subject = $1`,
    [friend],
  )
  named.add(friend)
  expect(await pass()).toBe(0)
  expect(await store.statusFor(inviterA)).toEqual({ pending: 1, credited: 0 })
})
