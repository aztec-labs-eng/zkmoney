import { peekAuthService } from "../../platform/auth/useAuthenticator"
import {
  bindSessionFromPointers,
  boundSession,
  getActiveCredentialId,
  getActiveStorageId,
  SESSION_POINTER_KEYS,
  type SessionBinding,
} from "../../platform/storage/activeStorage"
import { clearClaimStash } from "../paylink/claimStash"

const same = (a: SessionBinding | null, b: SessionBinding | null) =>
  a === b || (!!a && !!b && a.storageId === b.storageId && a.credentialId === b.credentialId)

let listener: ((event: StorageEvent) => void) | undefined

/**
 * Bind this tab to the session the pointers name, and keep it honest afterwards: the `storage`
 * event fires only for another tab's writes, so a pointer that no longer matches the bound session
 * means that tab logged out, forgot the browser, or entered another account. This tab then drops
 * its key and its claim stash and reloads in place (a `/link#fragment` keeps its fragment) instead
 * of writing under a session that is no longer its own. Subscribe first, then bind, so a change
 * landing during the bind is not missed. Called once, before anything scoped is built.
 */
export function initSessionBinding(): SessionBinding | null {
  if (listener) return boundSession()
  listener = (event: StorageEvent) => {
    if (event.key !== null && !SESSION_POINTER_KEYS.includes(event.key)) return
    const storageId = getActiveStorageId()
    const now = storageId ? { storageId, credentialId: getActiveCredentialId() } : null
    if (same(now, boundSession())) return
    peekAuthService()?.lockOut()
    clearClaimStash()
    location.reload()
  }
  if (typeof window !== "undefined") window.addEventListener("storage", listener)
  return bindSessionFromPointers()
}

/** Tests only: drop the listener so the next test arms afresh. */
export function __disarmSessionGuardForTests(): void {
  if (listener && typeof window !== "undefined") window.removeEventListener("storage", listener)
  listener = undefined
}
