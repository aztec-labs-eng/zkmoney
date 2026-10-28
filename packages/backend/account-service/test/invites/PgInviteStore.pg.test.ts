import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { INVITE_CODE, PgInviteStore } from "../../src/invites/PgInviteStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const store = new PgInviteStore(pool, hasher)
const [inviter, friend, other] = ["0xa1", "0xa2", "0xa3"]

beforeEach(() => pool.query("TRUNCATE invite_codes, referrals"))
afterAll(() => pool.end())

describe("PgInviteStore", () => {
  it("creates one code per subject in the campaign format", async () => {
    const code = await store.codeFor(inviter)
    expect(code).toMatch(INVITE_CODE)
    expect(await store.codeFor(inviter)).toBe(code)
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => store.codeFor(other)))
    expect(new Set(concurrent).size).toBe(1)
  })

  it("redraws a code another subject holds", async () => {
    const draws = ["bbbbbbb", "bbbbbbb", "ccccccc"]
    const drawing = new PgInviteStore(pool, hasher, () => draws.shift()!)
    expect(await drawing.codeFor(inviter)).toBe("bbbbbbb")
    expect(await drawing.codeFor(other)).toBe("ccccccc")
  })

  it("keeps the first attribution and counts it for its inviter", async () => {
    const code = await store.codeFor(inviter)
    expect(await store.attribute(friend, code)).toBe(true)
    expect(await store.attribute(friend, await store.codeFor(other))).toBe(false)
    await pool.query("UPDATE referrals SET credited_at = now()")
    expect(await store.attribute(other, code)).toBe(true)
    expect(await store.statusFor(inviter)).toEqual({ pending: 1, credited: 1 })
    expect(await store.statusFor(other)).toEqual({ pending: 0, credited: 0 })
  })

  it("answers an alias code with its owner and keeps one canonical code", async () => {
    const code = await store.codeFor(inviter)
    await pool.query(
      "INSERT INTO invite_codes (code, subject, canonical) VALUES ('kmnpqrs', $1, false)",
      [inviter],
    )
    expect(await store.codeFor(inviter)).toBe(code)
    expect(await store.attribute(friend, "kmnpqrs")).toBe(true)
    expect(await store.statusFor(inviter)).toEqual({ pending: 1, credited: 0 })
  })

  it("refuses self-referral and an unknown code", async () => {
    const code = await store.codeFor(inviter)
    await expect(store.attribute(inviter, code)).rejects.toMatchObject({ status: 403 })
    await expect(store.attribute(friend, "bbbbbbb")).rejects.toMatchObject({ status: 404 })
    expect((await pool.query("SELECT 1 FROM referrals")).rowCount).toBe(0)
  })
})
