/**
 * Pending-registration-aware user copy for the surfaces that expose the @tag before the
 * Registry confirms it. Copy only — the deposit address itself always comes from the on-chain
 * resolver; nothing here derives or caches one.
 */

import { PendingRegistrationStore, registrationUiState } from "@obsidion/front-core"

function pendingState(): "none" | "pending" | "escalated" | "failed" {
  try {
    const store = PendingRegistrationStore.get()
    return registrationUiState(store.current())
  } catch {
    // Store not registered yet (boot ordering) — treat as no pending registration.
    return "none"
  }
}

/** Alert copy for a deposit-address resolve failure. */
export function depositResolveErrorCopy(): { title: string; message: string } {
  const state = pendingState()
  if (state === "pending" || state === "escalated") {
    return {
      title: "Tag still registering",
      message:
        "Deposits by name become available once your tag finishes registering. " +
        "This usually takes a minute — try again shortly.",
    }
  }
  return {
    title: "Couldn't get deposit address",
    message:
      "Couldn't resolve your deposit address. Check that your name is registered and the resolver is reachable.",
  }
}

/** Warning before sharing a tag-bearing link while registration is pending; null when confirmed. */
export function pendingTagShareWarning(): string | null {
  const state = pendingState()
  if (state === "pending" || state === "escalated") {
    return (
      "Your tag is still registering — this link may not resolve for the recipient until " +
      "registration completes (usually within a minute)."
    )
  }
  return null
}
