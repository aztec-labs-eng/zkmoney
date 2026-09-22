// Arriving signed out. The wallet owns sign-out for the account, but the campaign's own session is
// an HTTP-only cookie on this origin, so the wallet can only ask: it sends people back to
// `/?signedout=1` and this ends the session here before the shell paints.

import { forgetCampaignSession } from "./registration/campaignSession"
import { clearCompletionState, resetAllPersistence, setJoined } from "./mocks"

const SIGNED_OUT_PARAM = "signedout"

/** A sign-out unanswered by then counts as failed, so the page never waits on it blank. */
export const SIGN_OUT_TIMEOUT_MS = 10_000

export type SignOutOutcome = "done" | "failed"

/** Whether this page load is the wallet handing someone back on their way out. */
export function arrivedSignedOut(search = window.location.search): boolean {
  return new URLSearchParams(search).get(SIGNED_OUT_PARAM) === "1"
}

/** Drops the marker, so a reload is an ordinary visit rather than a second sign-out. */
export function stripSignedOutParam(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has(SIGNED_OUT_PARAM)) return
  url.searchParams.delete(SIGNED_OUT_PARAM)
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}

/**
 * End the campaign session. Local state goes first, the session marker with it, so no load on this
 * device restores the server session again whatever the request answers. "failed" is a non-2xx
 * answer, a timeout, or no answer at all: the cookie may still stand on the server, and the caller
 * keeps the shell from mounting until a retry lands "done".
 */
export async function completeSignOut({
  timeoutMs = SIGN_OUT_TIMEOUT_MS,
}: { timeoutMs?: number } = {}): Promise<SignOutOutcome> {
  setJoined(false)
  clearCompletionState()
  resetAllPersistence()
  forgetCampaignSession()
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const res = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: abort.signal,
    })
    return res.ok ? "done" : "failed"
  } catch {
    return "failed"
  } finally {
    clearTimeout(timer)
  }
}
