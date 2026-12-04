import { WalletError } from "@obsidion/core/errors"

/**
 * Why the tag names another L2 account than the link pins. `moved`: the tag's account recorded the
 * pinned address before, as when a backup passkey moves the account to a new address. `otherOwner`:
 * it never did. `unknown`: its history could not be read.
 */
export type RequesterMismatch = "moved" | "otherOwner" | "unknown"

/** The refusal of a link whose tag names another L2 account; `data.reason` says why. */
export function requesterMismatch(tag: string, reason: RequesterMismatch): WalletError {
  return new WalletError("contact.requestMismatch", reason, { data: { tag, reason } })
}
