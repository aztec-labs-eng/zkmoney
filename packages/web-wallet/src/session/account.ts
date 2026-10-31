import type { Fr } from "@aztec-labs/aztec.js/fields"
import { legacyStore, type ReadonlyStore, type Sourced, type Write } from "@obsidion/front-core"
import type { AlphaAuthProvider, ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../config/env"
import { SessionChangedError } from "../platform/auth/sessionErrors"
import { getAuthService } from "../platform/auth/useAuthenticator"
import { getActiveCredentialId } from "../platform/storage/activeStorage"
import { stageDeviceKeys } from "../platform/storage/deviceKeys"
import { walletStorage } from "../platform/storage/walletStorage"
import { hasOpeningBreadcrumb, rememberUsertag } from "../platform/auth/WebPasskeyIdentityMap"

export type WalletIdentity = {
  /** Absent until a name is registered: the wallet runs nameless and tag surfaces prompt for one. */
  handle?: string
  address: string
  claimedAt: number
  /** The L1 registration is not yet confirmed — tag surfaces render claiming-in-progress. */
  pending?: boolean
}

const STORAGE_KEY = "webwallet.identity"
/** The receipt of the deposit that bought entry: it is cleared with the identity. */
export const DEPOSIT_ENTRY_KEY = "webwallet.depositAdmission"
export const DEPOSIT_ENTRY_CHANGED = "webwallet:deposit-admission-changed"

/**
 * Device-local record of the entered account — its L2 address plus the claimed
 * @tag once one exists. Its presence is what gates the wallet routes; absence
 * sends the visitor to /claim. Clearing it means re-onboarding (or, later,
 * returning-user entry via /enter).
 */
export function loadWalletIdentity({ saved = false } = {}): WalletIdentity | null {
  return decodeIdentity(
    saved ? walletStorage.getCommitted(STORAGE_KEY) : walletStorage.getItem(STORAGE_KEY),
  )
}

function decodeIdentity(raw: string | null): WalletIdentity | null {
  try {
    if (!raw) return null
    const parsed = JSON.parse(raw) as WalletIdentity
    if (typeof parsed.address !== "string") return null
    if (parsed.handle !== undefined && typeof parsed.handle !== "string") return null
    return parsed
  } catch {
    return null
  }
}

/** The identity, read again on every write. */
export function walletIdentity(): ReadonlyStore<Sourced<WalletIdentity | null>> {
  return legacyStore(
    {
      read: () => loadWalletIdentity(),
      subscribe: (onChange) =>
        walletStorage.onCommit((ops) => {
          if (ops.some(([key]) => key === STORAGE_KEY)) onChange()
        }),
    },
    null,
  )
}

/**
 * Resolves once the identity is saved and the passkey hint is saved too, and rejects when the
 * identity could not be saved; a caller about to enter the wallet or leave the page awaits it.
 * Settled tags only: a pending claim can still lose the name race, and a nameless save must not
 * disturb a hint from an earlier claim. The session's passkey carries the tag through logout
 * and account switching, which clear this record. `stillOwns` reaches the hint's write: a sign-in
 * that ended while the map lock was held leaves it unwritten.
 */
export function saveWalletIdentity(
  identity: WalletIdentity,
  stillOwns?: () => boolean,
): Promise<void> {
  const saved = walletStorage.commitItem(STORAGE_KEY, JSON.stringify(identity))
  const credentialId = getActiveCredentialId()
  const handle = identity.handle
  if (identity.pending || !handle || !credentialId) return saved
  return saved.then(() =>
    rememberUsertag(getConfig().rpId, credentialId, handle, stillOwns).catch(() => {}),
  )
}

/** Stages the identity's removal in `w`, with the deposit-entry receipt that goes with it. */
export function stageIdentityCleared(w: Write): void {
  stageDeviceKeys(w, { identity: null })
  w.remove(DEPOSIT_ENTRY_KEY)
}

export function clearWalletIdentity(): void {
  walletStorage.removeItem(STORAGE_KEY)
  walletStorage.removeItem(DEPOSIT_ENTRY_KEY)
  window.dispatchEvent(new Event(DEPOSIT_ENTRY_CHANGED))
}

/**
 * L1 confirmed: drop the pending marker so tag surfaces render settled ownership. Returns the
 * settled tag, whose name grant is then spent.
 */
export function confirmWalletIdentity(): string | undefined {
  const identity = loadWalletIdentity()
  if (!identity?.pending) return undefined
  const { pending: _pending, ...settled } = identity
  saveWalletIdentity(settled).catch((e) => console.error("[walletIdentity] confirm not saved:", e))
  return settled.handle
}

/** The name race was lost: a pending identity must never be presented as owned. */
export function retractPendingWalletIdentity(): void {
  if (loadWalletIdentity()?.pending) clearWalletIdentity()
}

/**
 * The wallet-route gate: entering the wallet needs BOTH the passkey breadcrumb
 * (created before entry) and the identity record — nameless is fine, the
 * record marks a completed entry while a missing one means onboarding died
 * before completion. An identity without the passkey breadcrumb is a stale
 * record (the account key is gone): treated as not onboarded. A passkey
 * deleted at the AUTHENTICATOR leaves both records intact and is locally
 * undetectable — that case surfaces as an assertion failure and belongs to the
 * /enter recovery slice.
 */
/** `saved` reads only a record already persisted, for a caller about to enter on it. */
export function loadOnboardedIdentity({ saved = false } = {}): WalletIdentity | null {
  if (!hasOpeningBreadcrumb(getConfig().rpId)) return null
  return loadWalletIdentity({ saved })
}

/**
 * Key material the L1 claim + FPC subscribe steps need, gathered after
 * `createAccount` (or a recovery flow in `oxideOnboarding`) has committed the MSK.
 */
export interface OnboardingKeys {
  account: ObsidionAccount
  secretKey: Fr
  authProvider: AlphaAuthProvider
  /** 0x-prefixed 64-byte (x‖y) passkey R1 pubkey. */
  pubkeyHex: string
}

export function pubkeyHexFrom(x: Buffer, y: Buffer): string {
  return `0x${Buffer.concat([x, y]).toString("hex")}`
}

/**
 * Gather the key material the claim + FPC steps need. Call right after
 * `createAccount` — `getAuthService()` is the same singleton it drove,
 * so the MSK / auth provider are already committed. The pair is the session's, so the account
 * must be too: one built for a session since replaced is refused as `SessionChangedError`.
 */
export async function collectOnboardingKeys(account: ObsidionAccount): Promise<OnboardingKeys> {
  const keys = await getAuthService().sessionKeys()
  if (!keys) throw new Error("wallet is locked — cannot continue onboarding") // slice-check-ignore: moved verbatim from oxideOnboarding
  if (account.getAuthProvider() !== keys.authProvider) throw new SessionChangedError()
  const { secretKey, authProvider } = keys
  const [x, y] = await authProvider.getPubkeys()
  return { account, secretKey, authProvider, pubkeyHex: pubkeyHexFrom(x, y) }
}
