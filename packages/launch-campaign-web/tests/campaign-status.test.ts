import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { CAMP, creditedReferrals, resolveCamp, subjectAddress } from "../src/api/campaignStatus"
import { dbRun, type Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"
import { FRIENDS_FOR_FREE_TAG } from "../lib/rewards/constants"

async function userDb(): Promise<Db> {
  const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
  await migrate(db)
  const at = new Date().toISOString()
  await dbRun(
    db,
    `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
     values ('u1', 'u1', 'u1@x.invalid', 'u1', 0, ?, ?)`,
    [at, at],
  )
  return db
}

const addClaim = (db: Db, category: number) =>
  dbRun(
    db,
    `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
     values (?, 'u1', ?, ?, '0x00', '0x00', ?)`,
    [`c${category}`, category, `0x${category}`, new Date().toISOString()],
  )

/** One referral row per invited friend; `reserved` stamps it as having reserved a tag. */
async function addFriend(db: Db, n: number, reserved = true): Promise<void> {
  const at = new Date().toISOString()
  await dbRun(
    db,
    `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
     values (?, ?, ?, ?, 0, ?, ?)`,
    [`f${n}`, `f${n}`, `f${n}@x.invalid`, reserved ? `f${n}` : null, at, at],
  )
  await dbRun(
    db,
    `insert into "invite_link" ("id", "code", "user_id", "source_type", "created_at")
     values ('l1', 'bcdfghk', 'u1', 'general-invite', ?) on conflict do nothing`,
    [at],
  )
  await dbRun(
    db,
    `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at", "reserved_at")
     values (?, 'l1', 'u1', ?, ?, ?)`,
    [`r${n}`, `f${n}`, at, reserved ? at : null],
  )
}

describe("resolveCamp", () => {
  it("is null for a user who has earned nothing", async () => {
    expect(await resolveCamp(await userDb(), "u1")).toBeNull()
  })

  it("is the zk.money camp once the eligibility claim exists", async () => {
    const db = await userDb()
    await addClaim(db, 1)
    expect(await resolveCamp(db, "u1")).toBe(CAMP.ZKMONEY)
  })

  it("ignores the Aztec-sale claim, which earns no tag", async () => {
    const db = await userDb()
    await addClaim(db, 2)
    expect(await resolveCamp(db, "u1")).toBeNull()
  })

  it("needs every friend the free tag asks for to have reserved a tag, not one fewer", async () => {
    const db = await userDb()
    for (let n = 1; n < FRIENDS_FOR_FREE_TAG; n++) await addFriend(db, n)
    expect(await resolveCamp(db, "u1")).toBeNull()
    await addFriend(db, FRIENDS_FOR_FREE_TAG)
    expect(await resolveCamp(db, "u1")).toBe(CAMP.INVITES)
  })

  it("a friend who only signed in counts for nothing", async () => {
    const db = await userDb()
    for (let n = 1; n < FRIENDS_FOR_FREE_TAG; n++) await addFriend(db, n)
    await addFriend(db, FRIENDS_FOR_FREE_TAG, false)
    expect(await creditedReferrals(db, "u1")).toBe(FRIENDS_FOR_FREE_TAG - 1)
    expect(await resolveCamp(db, "u1")).toBeNull()
  })
})

describe("subjectAddress", () => {
  it("is null until the user has a wallet address", async () => {
    expect(await subjectAddress(await userDb(), "u1")).toBeNull()
  })

  it("lowercases the primary address, which is what account-service keys on", async () => {
    const db = await userDb()
    await dbRun(
      db,
      `insert into "walletAddress" ("id", "user_id", "address", "chain_id", "is_primary", "created_at")
       values ('w1', 'u1', ?, 1, 1, ?)`,
      [`0x${"AB".repeat(20)}`, new Date().toISOString()],
    )
    expect(await subjectAddress(db, "u1")).toBe(`0x${"ab".repeat(20)}`)
  })
})
