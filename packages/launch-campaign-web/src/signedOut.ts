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

/** Reflect a pending sign-out in the URL. An in-app sign-out carries no marker of its own, unlike a
 *  wallet handoff, so a failure sets one and a reload asks the server again. */
function setSignedOutMarker(present: boolean): void {
  const url = new URL(window.location.href)
  if (present) url.searchParams.set(SIGNED_OUT_PARAM, "1")
  else url.searchParams.delete(SIGNED_OUT_PARAM)
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}

/**
 * End the campaign session. Local state goes first, the session marker with it, so the shell lands
 * on the landing page and nothing reads a cookie the request may leave standing. Only a 2xx strips
 * the marker, so a reload is an ordinary visit; a refusal, a rejected fetch or a timeout sets it, so
 * a reload asks the server again whether the sign-out began at a wallet handoff or in-app.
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
    if (!res.ok) {
      setSignedOutMarker(true)
      return "failed"
    }
  } catch {
    setSignedOutMarker(true)
    return "failed"
  } finally {
    clearTimeout(timer)
  }
  setSignedOutMarker(false)
  return "done"
}
