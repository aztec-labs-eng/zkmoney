import { selectWebPasskeyRpId } from "@obsidion/passkey-web"

const SESSION_RP_KEY = "lcw.passkey-session-rp"

export function rememberCampaignSession(): void {
  try {
    localStorage.setItem(SESSION_RP_KEY, selectWebPasskeyRpId(import.meta.env))
  } catch {
    // Without persistence, the next load requires a new sign-in.
  }
}

export function hasCurrentCampaignSession(): boolean {
  try {
    return localStorage.getItem(SESSION_RP_KEY) === selectWebPasskeyRpId(import.meta.env)
  } catch {
    return false
  }
}

/** Everything this origin keeps about the signed-in account: the session marker, the passkey
 * hint and the reservation. Without the marker no session is read, whatever cookie survives. */
export function forgetCampaignSession(): void {
  for (const key of [SESSION_RP_KEY, "lcw.passkey-hint", "lcw.reservation"]) {
    localStorage.removeItem(key)
  }
}

export function discardIncompatibleCampaignSession(): boolean {
  if (hasCurrentCampaignSession()) return false
  forgetCampaignSession()
  return true
}
