// A claim, refund and cancel spend the same nullifier, so a refund of a link another device claimed
// or refunded before the sweep saw it reverts with a nullifier-already-spent error. Match only that
// revert, which shows as `paylink.alreadySpent`; fee and network errors fall through to generic
// handling.

import { diagnosticText, WalletError } from "../../../engine/errors"

const ALREADY_SPENT_PATTERNS = [
  "existing nullifier",
  "nullifier already exists",
  "duplicate nullifier",
  "already nullified",
  "note has been nullified",
]

/**
 * True when `error` is `paylink.alreadySpent`, or its message looks like a nullifier-already-spent
 * revert.
 */
export function isPaylinkAlreadySpentRevert(error: unknown): boolean {
  if (error instanceof WalletError && error.code === "paylink.alreadySpent") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return ALREADY_SPENT_PATTERNS.some((p) => msg.includes(p))
}

const WINDOW_PATTERNS = [
  // `enforce_window`: the anchor block is still before the window opens (fails in simulation).
  "window not open",
  // The tx expired at the window's end before the node accepted it.
  "invalid expiration timestamp",
  "timestamp mismatch",
]

/**
 * True when the escrow's time gate rejected the action (too early in simulation, too late at
 * send) or the wallet pre-flight caught it first. Time moved on between offer and inclusion;
 * nothing was spent.
 */
export function isPaylinkWindowRevert(error: unknown): boolean {
  if (isPaylinkWindowNotOpenRevert(error)) return true
  if (error instanceof WalletError && error.code === "paylink.windowClosed") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return WINDOW_PATTERNS.some((p) => msg.includes(p))
}

/** The window revert that waiting fixes: the window has not opened yet. */
export function isPaylinkWindowNotOpenRevert(error: unknown): boolean {
  if (error instanceof WalletError && error.code === "paylink.windowNotOpen") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return msg.includes(WINDOW_PATTERNS[0])
}
