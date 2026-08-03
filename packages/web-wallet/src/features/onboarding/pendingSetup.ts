import type { NameClaimResponse } from "@obsidion/front-core"

/**
 * Device-local record of a claim whose sponsored account setup hasn't run yet.
 * Onboarding writes it instead of sending the setup tx; the first flow that
 * needs an initialized account consumes it (see accountSetup.ts). The claim
 * artifacts (nonce/deadline/signature) are the single-use eligibility witness
 * for ClaimFPC `subscribe_with_name_claim` — they cannot be re-fetched once
 * the name is claimed, so losing this record means losing the subscription.
 */
export interface PendingAccountSetup {
  handle: string
  address: string
  claim: NameClaimResponse
}

const STORAGE_KEY = "webwallet.pending-account-setup"

export function savePendingAccountSetup(record: PendingAccountSetup): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(record))
}

export function loadPendingAccountSetup(): PendingAccountSetup | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PendingAccountSetup
    return typeof parsed.handle === "string" && parsed.claim ? parsed : null
  } catch {
    return null
  }
}

export function clearPendingAccountSetup(): void {
  localStorage.removeItem(STORAGE_KEY)
}

export function hasPendingAccountSetup(): boolean {
  return loadPendingAccountSetup() !== null
}
