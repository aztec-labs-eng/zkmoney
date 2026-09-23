// Arriving signed out. The wallet owns sign-out for the account, but the campaign's own session is
// an HTTP-only cookie on this origin, so the wallet can only ask: it sends people back to
// `/?signedout=1` and this clears the session here before the shell paints.

import { clearCompletionState, resetAllPersistence, setJoined } from "./mocks"

const SIGNED_OUT_PARAM = "signedout"

/** Whether this page load is the wallet handing someone back on their way out. */
export function arrivedSignedOut(search = window.location.search): boolean {
  return new URLSearchParams(search).get(SIGNED_OUT_PARAM) === "1"
}

/**
 * End the campaign session. Local state goes first, so the shell lands on the landing page even
 * when the request fails, and the param is stripped so a reload is an ordinary visit rather than a
 * second sign-out.
 */
export async function completeSignOut(): Promise<void> {
  setJoined(false)
  clearCompletionState()
  resetAllPersistence()
  try {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
  } catch {
    // A cookie that outlives the request restores the session on the next visit; the local state
    // cleared above still lands this one signed out.
  }
  const url = new URL(window.location.href)
  url.searchParams.delete(SIGNED_OUT_PARAM)
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}
