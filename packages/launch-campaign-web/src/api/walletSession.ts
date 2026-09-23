// The signed-in return leg of a campaign sign-in. The wallet asserts the passkey, derives the same
// bootstrap key the campaign signed this user up with, and signs a proof carrying the campaign's own
// intent state; the campaign posts it from its origin and gets a session cookie. Signature-bound
// like the admission check, and single-use by state (src/api/auth.ts).

import { recoverMessageAddress } from "viem"
import {
  WALLET_SESSION_MAX_SKEW_SECONDS,
  WALLET_SESSION_STATE_RE,
  walletSessionPreimage,
} from "../../lib/walletSession"
import { userIdByAddress } from "./admissionVerify"
import type { Db } from "./db"

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/

export interface WalletSessionRequest {
  address: string
  state: string
  /** Unix seconds, from the wallet's clock. */
  timestamp: number
  /** EIP-191 personal-sign over `walletSessionPreimage(address, state, timestamp)`. */
  signature: string
}

export type WalletSessionResult =
  | { kind: "ok"; userId: string }
  | { kind: "unknown-address" }
  | { kind: "unauthorized"; reason: "stale-timestamp" | "bad-signature" }

export function parseWalletSessionRequest(body: unknown): WalletSessionRequest | null {
  if (typeof body !== "object" || body === null) return null
  const { address, state, timestamp, signature } = body as Record<string, unknown>
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null
  if (typeof state !== "string" || !WALLET_SESSION_STATE_RE.test(state)) return null
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return null
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) return null
  return { address, state, timestamp, signature }
}

export async function verifyWalletSessionRequest(
  db: Db,
  req: WalletSessionRequest,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<WalletSessionResult> {
  if (Math.abs(nowSeconds - req.timestamp) > WALLET_SESSION_MAX_SKEW_SECONDS) {
    return { kind: "unauthorized", reason: "stale-timestamp" }
  }
  const recovered = await recoverMessageAddress({
    message: walletSessionPreimage(req.address, req.state, req.timestamp),
    signature: req.signature as `0x${string}`,
  }).catch(() => null)
  if (!recovered || recovered.toLowerCase() !== req.address.toLowerCase()) {
    return { kind: "unauthorized", reason: "bad-signature" }
  }
  const userId = await userIdByAddress(db, req.address)
  if (!userId) return { kind: "unknown-address" }
  return { kind: "ok", userId }
}
