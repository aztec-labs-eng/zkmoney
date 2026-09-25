// Claim write-back by key, the admissionVerify.ts pattern: the wallet holds the campaign bootstrap
// key but no campaign session, so a personal-sign over a namespaced, timestamped preimage proves
// possession and the route can be CORS-open. Stamps user.tag_claimed_at, which is what stops the
// 24h expiry reminder for a tag its owner already claimed.

import { campaignTagClaimedPreimage } from "@obsidion/core/constants"
import { recoverMessageAddress } from "viem"
import { isBareTag } from "../tagShape"
import { dbGet, type Db } from "./db"
import { normalizeHandle } from "./push"
import { recordTagClaimed } from "./reminders"

/** Bounds replay of an intercepted signature; generous enough for client clock drift. */
export const TAG_CLAIMED_MAX_SKEW_SECONDS = 300

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/

export interface TagClaimedRequest {
  address: string
  handle: string
  /** Unix seconds, from the client's clock. */
  timestamp: number
  /** EIP-191 personal-sign over `campaignTagClaimedPreimage(address, handle, timestamp)`. */
  signature: string
}

export type TagClaimedResult =
  | { kind: "ok" }
  | { kind: "unknown-address" }
  /** The handle the caller claims is not the one the reserve proxy bound to this user. */
  | { kind: "handle-mismatch" }
  | { kind: "unauthorized" }

export function parseTagClaimedRequest(body: unknown): TagClaimedRequest | null {
  if (typeof body !== "object" || body === null) return null
  const { address, handle, timestamp, signature } = body as Record<string, unknown>
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null
  if (typeof handle !== "string" || !isBareTag(normalizeHandle(handle))) return null
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return null
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) return null
  return { address, handle, timestamp, signature }
}

export async function verifyAndRecordTagClaimed(
  db: Db,
  req: TagClaimedRequest,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<TagClaimedResult> {
  if (Math.abs(nowSeconds - req.timestamp) > TAG_CLAIMED_MAX_SKEW_SECONDS) {
    return { kind: "unauthorized" }
  }
  const recovered = await recoverMessageAddress({
    message: campaignTagClaimedPreimage(req.address, req.handle, req.timestamp),
    signature: req.signature as `0x${string}`,
  }).catch(() => null)
  if (!recovered || recovered.toLowerCase() !== req.address.toLowerCase()) {
    return { kind: "unauthorized" }
  }

  const row = await dbGet<{ userId: string; handle: string | null }>(
    db,
    `select w."user_id" as "userId", u."handle" from "walletAddress" w
     join "user" u on u."id" = w."user_id"
     where lower(w."address") = ? order by w."is_primary" desc, w."created_at" asc limit 1`,
    [req.address.toLowerCase()],
  )
  if (!row) return { kind: "unknown-address" }
  if (!row.handle || row.handle.toLowerCase() !== normalizeHandle(req.handle)) {
    return { kind: "handle-mismatch" }
  }
  await recordTagClaimed(db, row.userId)
  return { kind: "ok" }
}
