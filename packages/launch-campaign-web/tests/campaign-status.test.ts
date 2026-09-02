import { DatabaseSync } from "node:sqlite"
import { hashTypedData } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { describe, expect, it } from "vitest"
import {
  CAMP,
  campaignStatusTypedData,
  createStatusSigner,
  resolveCamp,
} from "../src/api/campaignStatus"
import { dbRun, type Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"

/**
 * The digest account-service verifies against. Recomputed here from the literal type, so a change
 * to the field order, the type string or the domain fails on this side too rather than only
 * showing up as every attestation being rejected in production.
 */
const PINNED_DIGEST = "0x301fa4ff75c498553729405538a53ff6c141c38a23de2b6e777b194494bd08f9"

const SUBJECT = `0x${"11".repeat(20)}` as const
const NAME_HASH = `0x${"22".repeat(32)}` as const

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

/** One row per attributed friend, which is what the dedupe index keys on. */
async function addFriend(db: Db, n: number): Promise<void> {
  const at = new Date().toISOString()
  await dbRun(
    db,
    `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
     values (?, ?, ?, ?, 0, ?, ?)`,
    [`f${n}`, `f${n}`, `f${n}@x.invalid`, `f${n}`, at, at],
  )
  await dbRun(
    db,
    `insert into "reward_action" ("id", "user_id", "type_id", "invited_user_id", "created_at")
     values (?, 'u1', 'invite-signup', ?, ?)`,
    [`r${n}`, `f${n}`, at],
  )
}

describe("campaignStatusTypedData", () => {
  it("hashes to the digest account-service pins", () => {
    const digest = hashTypedData(
      campaignStatusTypedData(1, {
        subject: SUBJECT,
        nameHash: NAME_HASH,
        camp: CAMP.ZKMONEY,
        issuedAt: 1000n,
        expiry: 2000n,
      }),
    )
    expect(digest).toBe(PINNED_DIGEST)
  })
})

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

  it("needs three attributed sign-ups, not two", async () => {
    const db = await userDb()
    await addFriend(db, 1)
    await addFriend(db, 2)
    expect(await resolveCamp(db, "u1")).toBeNull()
    await addFriend(db, 3)
    expect(await resolveCamp(db, "u1")).toBe(CAMP.INVITES)
  })
})

describe("createStatusSigner", () => {
  it("attests nothing without a configured key", () => {
    expect(createStatusSigner(undefined, 1)).toBeNull()
  })

  it("signs a recoverable attestation bound to one subject and one name", async () => {
    const key = generatePrivateKey()
    const signer = createStatusSigner(key, 1)!
    const attestation = await signer.sign({
      subject: SUBJECT,
      nameHash: NAME_HASH,
      camp: CAMP.ZKMONEY,
    })
    expect(attestation.subject).toBe(SUBJECT)
    expect(attestation.nameHash).toBe(NAME_HASH)
    expect(Number(attestation.expiry)).toBeGreaterThan(Number(attestation.issuedAt))
    const valid = await privateKeyToAccount(key).address
    const { verifyTypedData } = await import("viem")
    expect(
      await verifyTypedData({
        ...campaignStatusTypedData(1, {
          subject: attestation.subject,
          nameHash: attestation.nameHash,
          camp: attestation.camp,
          issuedAt: BigInt(attestation.issuedAt),
          expiry: BigInt(attestation.expiry),
        }),
        address: valid,
        signature: attestation.signature,
      }),
    ).toBe(true)
  })
})
