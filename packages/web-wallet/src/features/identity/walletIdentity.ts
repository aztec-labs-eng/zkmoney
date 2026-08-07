import { getConfig } from "../../config/env"
import { hasMskRootBreadcrumb } from "../../platform/auth/WebPasskeyIdentityMap"

export type WalletIdentity = {
  handle: string
  address: string
  claimedAt: number
  /** The L1 registration is not yet confirmed — tag surfaces render claiming-in-progress. */
  pending?: boolean
}

const STORAGE_KEY = "webwallet.identity"

/**
 * Device-local record of the claimed @tag and its L2 account, written when
 * onboarding completes. Its presence is what gates the wallet routes; absence
 * sends the visitor to /claim. Clearing it means re-onboarding (or, later,
 * returning-user entry via /enter).
 */
export function loadWalletIdentity(): WalletIdentity | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as WalletIdentity
    return typeof parsed.handle === "string" && typeof parsed.address === "string" ? parsed : null
  } catch {
    return null
  }
}

export function saveWalletIdentity(identity: WalletIdentity): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(identity))
}

export function clearWalletIdentity(): void {
  localStorage.removeItem(STORAGE_KEY)
}

/** L1 confirmed: drop the pending marker so tag surfaces render settled ownership. */
export function confirmWalletIdentity(): void {
  const identity = loadWalletIdentity()
  if (!identity?.pending) return
  const { pending: _pending, ...settled } = identity
  saveWalletIdentity(settled)
}

/** The name race was lost: a pending identity must never be presented as owned. */
export function retractPendingWalletIdentity(): void {
  if (loadWalletIdentity()?.pending) clearWalletIdentity()
}

/**
 * The wallet-route gate: entering the wallet needs BOTH the passkey breadcrumb
 * (created before the claim) and the claimed handle. Passkey but no handle —
 * onboarding died before the claim landed — means claiming again. A handle
 * without the passkey breadcrumb is a stale record (the account key is gone):
 * treated as not onboarded. A passkey deleted at the AUTHENTICATOR leaves both
 * records intact and is locally undetectable — that case surfaces as an
 * assertion failure and belongs to the /enter recovery slice.
 */
export function loadOnboardedIdentity(): WalletIdentity | null {
  if (!hasMskRootBreadcrumb(getConfig().rpId)) return null
  return loadWalletIdentity()
}
