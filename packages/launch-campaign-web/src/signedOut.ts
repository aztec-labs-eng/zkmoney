// Arriving signed out. The wallet owns sign-out for the account, but the campaign's own session is
// an HTTP-only cookie on this origin, so the wallet can only ask: it sends people back to
// `/?signedout=1` and this clears the session here before the shell paints.

import { forgetCampaignSession } from "./registration/campaignSession"
import { clearCompletionState, resetAllPersistence, setJoined } from "./mocks"

const SIGNED_OUT_PARAM = "signedout"

/** A request that has not answered by then is a failed sign-out: the shell paints signed out anyway. */
export const SIGN_OUT_TIMEOUT_MS = 10_000

export type SignOutOutcome = "done" | "failed"

/** Whether this page load is the wallet handing someone back on their way out. */
export function arrivedSignedOut(search = window.location.search): boolean {
  return new URLSearchParams(search).get(SIGNED_OUT_PARAM) === "1"
}

/**
 * End the campaign session. Local state goes first, the session marker with it, so the shell lands
 * on the landing page and nothing reads a cookie the request may leave standing. Only a 2xx strips
 * the param, so a reload is an ordinary visit; a refusal, a rejected fetch or a timeout keeps it,
 * so a reload asks the server again.
 */
export async function completeSignOut(timeoutMs = SIGN_OUT_TIMEOUT_MS): Promise<SignOutOutcome> {
  setJoined(false)
  clearCompletionState()
  resetAllPersistence()
  forgetCampaignSession()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: controller.signal,
    })
    if (!res.ok) return "failed"
  } catch {
    return "failed"
  } finally {
    clearTimeout(timer)
  }
  const url = new URL(window.location.href)
  url.searchParams.delete(SIGNED_OUT_PARAM)
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
  return "done"
}
