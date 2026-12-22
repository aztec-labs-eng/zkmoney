import { diagnosticText, WalletError } from "../../../engine/errors"

const ALREADY_SPENT_PATTERNS = [
  "existing nullifier",
  "nullifier already exists",
  "duplicate nullifier",
  "already nullified",
  "note has been nullified",
]

export function isPaylinkAlreadySpentRevert(error: unknown): boolean {
  if (error instanceof WalletError && error.code === "paylink.alreadySpent") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return ALREADY_SPENT_PATTERNS.some((p) => msg.includes(p))
}

const WINDOW_PATTERNS = ["window not open", "invalid expiration timestamp", "timestamp mismatch"]

export function isPaylinkWindowRevert(error: unknown): boolean {
  if (isPaylinkWindowNotOpenRevert(error)) return true
  if (error instanceof WalletError && error.code === "paylink.windowClosed") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return WINDOW_PATTERNS.some((p) => msg.includes(p))
}

export function isPaylinkWindowNotOpenRevert(error: unknown): boolean {
  if (error instanceof WalletError && error.code === "paylink.windowNotOpen") return true
  const msg = diagnosticText(error ?? "").toLowerCase()
  return msg.includes(WINDOW_PATTERNS[0])
}
