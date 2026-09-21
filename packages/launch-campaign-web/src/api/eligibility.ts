// Eligibility domain state. The committed tree metadata below is the single trust anchor: its root
// is what GET /api/eligibility/root publishes and the only one POST /api/eligibility/claim
// (src/api/app.ts) verifies proofs against. The leaf hashes the client checks addresses against are
// not served from here — they are a static file named by this root
// (scripts/lib/eligibility-artifact.ts) — so no address ever reaches this server and nothing the
// client needs about the list does either. Regenerating the tree (pnpm generate:eligibility-tree)
// and redeploying rotates the one valid root for both sides at once.

import { randomUUID } from "node:crypto"
import { toHex, type Hex } from "viem"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import type { EligibleAddressTreeMeta } from "../../lib/eligibility/tree"
import treeJson from "../../lib/eligibility/data/eligible-addresses-tree.json"
import { dbGet, type Db } from "./db"

export const ELIGIBILITY_TREE = treeJson as EligibleAddressTreeMeta

/** The only Merkle root a submitted proof is accepted against. */
export const ELIGIBILITY_ROOT: Hex = toHex(BigInt(ELIGIBILITY_TREE.root), { size: 32 })

/** True when inserted; false when this (category, nullifier) was already claimed. */
export async function insertClaim(
  db: Db,
  claim: { userId: string; category: number; nullifier: string; merkleRoot: string; proof: string },
): Promise<boolean> {
  const id = randomUUID()
  if (db.kind === "sqlite") {
    const res = db.database
      .prepare(
        `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
         values (?, ?, ?, ?, ?, ?, ?) on conflict ("category", "nullifier") do nothing`,
      )
      .run(
        id,
        claim.userId,
        claim.category,
        claim.nullifier,
        claim.merkleRoot,
        claim.proof,
        new Date().toISOString(),
      )
    return res.changes > 0
  }
  const res = await db.pool.query(
    `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
     values ($1, $2, $3, $4, $5, $6, now()) on conflict ("category", "nullifier") do nothing`,
    [id, claim.userId, claim.category, claim.nullifier, claim.merkleRoot, claim.proof],
  )
  return (res.rowCount ?? 0) > 0
}

/** True when this (category, nullifier) pair is already burned. */
export async function claimExists(db: Db, category: number, nullifier: string): Promise<boolean> {
  const row = await dbGet<{ one: number }>(
    db,
    `select 1 as "one" from "eligibility_claim" where "category" = ? and "nullifier" = ?`,
    [category, nullifier],
  )
  return row !== null
}

// Per-category boolean flag on the user row, set when a verified proof awards the category.
const USER_FLAG_COLUMN: Record<EligibleAddressCategoryId, string> = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "past_zkmoney_user",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "aztec_token_sale_participant",
}

export async function setUserCategoryFlag(
  db: Db,
  userId: string,
  category: EligibleAddressCategoryId,
): Promise<void> {
  const column = USER_FLAG_COLUMN[category]
  if (db.kind === "sqlite") {
    db.database.prepare(`update "user" set "${column}" = 1 where "id" = ?`).run(userId)
    return
  }
  await db.pool.query(`update "user" set "${column}" = true where "id" = $1`, [userId])
}

export async function claimedCategories(db: Db, userId: string): Promise<number[]> {
  if (db.kind === "sqlite") {
    const rows = db.database
      .prepare(`select "category" from "eligibility_claim" where "user_id" = ?`)
      .all(userId) as { category: number }[]
    return rows.map((r) => r.category)
  }
  const res = await db.pool.query(
    `select "category" from "eligibility_claim" where "user_id" = $1`,
    [userId],
  )
  return (res.rows as { category: number }[]).map((r) => r.category)
}
