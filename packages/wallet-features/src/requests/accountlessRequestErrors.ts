import { WalletError } from "@obsidion/core/errors"

export type RequesterMismatch = "moved" | "otherOwner" | "unknown"

export function requesterMismatch(tag: string, reason: RequesterMismatch): WalletError {
  return new WalletError("contact.requestMismatch", reason, { data: { tag, reason } })
}
