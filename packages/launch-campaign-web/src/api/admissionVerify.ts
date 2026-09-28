// Key-possession lookups: the wallet holds the campaign bootstrap key but not the campaign session
// cookie (HTTP-only, campaign-origin), and the campaign's own "Use your passkey" holds candidate
// keys before it has a session. The bootstrap EOA is the join key: the campaign signs users in with
// it over SIWE, and both fronts derive it from the passkey PRF the same way. A personal-sign over a
// namespaced, timestamped preimage proves key possession; no session, no cookies, so the routes
// (admission, invite links) can be CORS-open.

import { recoverMessageAddress } from "viem"
import { admissionVerifyPreimage } from "../../lib/admissionPreimage"
import type { AdmissionState } from "../../lib/rewards/constants"
import { dbGet, type Db } from "./db"
import { admissionState } from "./rewards"

/** Bounds replay of an intercepted signature; generous enough for client clock drift. */
export const ADMISSION_VERIFY_MAX_SKEW_SECONDS = 300

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/

export interface AdmissionVerifyRequest {
  address: string
  /** Unix seconds, from the client's clock. */
  timestamp: number
  /** EIP-191 personal-sign over `admissionVerifyPreimage(address, timestamp)`. */
  signature: string
}

export type AdmissionVerifyResult =
  | { kind: "ok"; state: AdmissionState }
  | { kind: "unknown-address" }
  | { kind: "unauthorized"; reason: "stale-timestamp" | "bad-signature" }

export function parseAdmissionVerifyRequest(body: unknown): AdmissionVerifyRequest | null {
  if (typeof body !== "object" || body === null) return null
  const { address, timestamp, signature } = body as Record<string, unknown>
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return null
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) return null
  return { address, timestamp, signature }
}

export type KeyOwnerResult =
  | { kind: "ok"; userId: string }
  | { kind: "unknown-address" }
  | { kind: "unauthorized"; reason: "stale-timestamp" | "bad-signature" }

/** The user a signed request's key belongs to. */
export async function resolveKeyOwner(
  db: Db,
  req: AdmissionVerifyRequest,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<KeyOwnerResult> {
  if (Math.abs(nowSeconds - req.timestamp) > ADMISSION_VERIFY_MAX_SKEW_SECONDS) {
    return { kind: "unauthorized", reason: "stale-timestamp" }
  }
  const recovered = await recoverMessageAddress({
    message: admissionVerifyPreimage(req.address, req.timestamp),
    signature: req.signature as `0x${string}`,
  }).catch(() => null)
  if (!recovered || recovered.toLowerCase() !== req.address.toLowerCase()) {
    return { kind: "unauthorized", reason: "bad-signature" }
  }

  // An address maps to one siwe user; primary-first makes a duplicate deterministic, not ambiguous.
  const row = await dbGet<{ userId: string }>(
    db,
    `select "user_id" as "userId" from "walletAddress"
     where lower("address") = ? order by "is_primary" desc, "created_at" asc limit 1`,
    [req.address.toLowerCase()],
  )
  return row ? { kind: "ok", userId: row.userId } : { kind: "unknown-address" }
}

export async function verifyAdmissionByAddress(
  db: Db,
  req: AdmissionVerifyRequest,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<AdmissionVerifyResult> {
  const owner = await resolveKeyOwner(db, req, nowSeconds)
  if (owner.kind !== "ok") return owner
  const state = await admissionState(db, owner.userId)
  if (!state) return { kind: "unknown-address" }
  return { kind: "ok", state }
}
