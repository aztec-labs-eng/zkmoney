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

export function discardIncompatibleCampaignSession(): boolean {
  if (hasCurrentCampaignSession()) return false
  for (const key of [SESSION_RP_KEY, "lcw.passkey-hint", "lcw.reservation"]) {
    localStorage.removeItem(key)
  }
  return true
}
