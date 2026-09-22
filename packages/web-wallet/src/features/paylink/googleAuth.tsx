/**
 * Google sign-in for email-locked paylink claims: OIDC implicit flow in a popup, returning an
 * `id_token` whose `nonce` claim is the poseidon2 binding to the claimer's address (what the zkJWT
 * circuit verifies). Same-origin storage relay + alive beacon: COOP `same-origin` severs
 * `window.opener` once the popup navigates to accounts.google.com, so `postMessage` cannot
 * deliver the result — `localStorage` is scoped to the origin rather than the browsing-context
 * group, so it still crosses.
 *
 * Closure: under cross-origin isolation (the deployed COOP `same-origin`) the browser replaces the
 * popup's browsing context on its first cross-origin navigation, so the opener's handle reports
 * `closed` from then on — a popup closed on Google looks the same as one still open. Only the
 * callback heartbeat and the caller's abort signal end such an attempt. Without isolation the
 * handle stays live and closing the popup ends the attempt directly.
 *
 * Google only: Apple's web flow requires `response_mode=form_post` for the email scope — a server
 * endpoint this stack doesn't have — so Apple-provider claims stay app-only.
 */
import { useEffect, useState } from "react"

export const GOOGLE_CALLBACK_PATH = "/auth/google/callback"

const RESULT_KEY = "obsidion-google-callback"
const ALIVE_KEY = "obsidion-google-callback-alive"
const BEAT_INTERVAL_MS = 400
const ALIVE_TIMEOUT_MS = 2_000
const POLL_MS = 250
const SIGNIN_TIMEOUT_MS = 5 * 60_000

/** The attempt ended by the user: the Cancel control, or the popup closed where the opener can see it. */
export class GoogleSignInCancelledError extends Error {
  override readonly name = "GoogleSignInCancelledError"
  constructor(message = "Google sign-in was cancelled") {
    super(message)
  }
}

export const isGoogleSignInCancelled = (e: unknown): e is GoogleSignInCancelledError =>
  e instanceof GoogleSignInCancelledError

interface GoogleRelayResult {
  idToken?: string
  state?: string
  error?: string
  createdAt?: number
}

// A callback can arrive after its opener was closed, and a heartbeat can outlive its result. Reap
// expired entries and orphan heartbeats without touching another live attempt's token.
function clearExpiredRelays() {
  for (const key of Object.keys(localStorage)) {
    const prefix = [RESULT_KEY, ALIVE_KEY].find((candidate) => key.startsWith(`${candidate}:`))
    if (!prefix) continue
    const state = key.slice(prefix.length + 1)
    const result = readResult(state)
    if (!result?.createdAt || Date.now() - result.createdAt > SIGNIN_TIMEOUT_MS) clearRelay(state)
  }
}

const clearRelay = (state: string) => {
  localStorage.removeItem(`${RESULT_KEY}:${state}`)
  localStorage.removeItem(`${ALIVE_KEY}:${state}`)
}

const readResult = (state: string): GoogleRelayResult | undefined => {
  const raw = localStorage.getItem(`${RESULT_KEY}:${state}`)
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as GoogleRelayResult
  } catch {
    return undefined
  }
}

const msSinceAlive = (state: string): number | undefined => {
  const raw = localStorage.getItem(`${ALIVE_KEY}:${state}`)
  if (!raw) return undefined
  const at = Number(raw)
  return Number.isFinite(at) ? Date.now() - at : undefined
}

/** States this document already relayed: a remount must not republish a token the opener took. */
const relayed = new Set<string>()

/** Runs inside the popup once Google redirects back to our origin. The id_token rides the URL
 * FRAGMENT (implicit flow), so it never reaches server logs. Beats while the result waits; the
 * opener clearing the result is the signal to stop and close. */
export function GoogleCallbackScreen() {
  const [message, setMessage] = useState("Finishing sign-in…")

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""))
    const idToken = params.get("id_token") ?? undefined
    const state = params.get("state")
    if (!state) {
      setMessage("Sign-in state is missing — close this window and try again.")
      return
    }
    const resultKey = `${RESULT_KEY}:${state}`
    if (!relayed.has(state)) {
      relayed.add(state)
      localStorage.setItem(
        resultKey,
        JSON.stringify({
          idToken,
          state,
          error: params.get("error") ?? (idToken ? undefined : "no id_token returned"),
          createdAt: Date.now(),
        } satisfies GoogleRelayResult),
      )
    } else if (localStorage.getItem(resultKey) === null) {
      window.close()
      return
    }
    const stop = () => {
      clearInterval(timer)
      clearRelay(state)
      window.close()
    }
    // A beat that finds the result gone would only leave an orphan heartbeat behind.
    const beat = () => {
      if (localStorage.getItem(resultKey) === null) return stop()
      localStorage.setItem(`${ALIVE_KEY}:${state}`, String(Date.now()))
    }
    const onTaken = (event: StorageEvent) => {
      if (event.key === resultKey && event.newValue === null) stop()
    }
    const timer = setInterval(beat, BEAT_INTERVAL_MS)
    beat()
    window.addEventListener("storage", onTaken)
    window.close()
    setMessage("Sign-in complete — you can close this window.")
    return () => {
      clearInterval(timer)
      window.removeEventListener("storage", onTaken)
    }
  }, [])

  return (
    <div style={{ padding: 24, textAlign: "center", color: "var(--text-secondary)" }}>
      {message}
    </div>
  )
}

/**
 * Opens Google's authorize page in a popup and resolves with the id_token. `nonce` must be the
 * decimal `PaylinkService.computeNonce(preimage, address)` string — Google echoes it into the
 * id_token's `nonce` claim, which is what binds the resulting zkJWT proof to the claimer.
 */
export async function signInWithGoogleIdToken(
  nonce: string,
  clientId: string,
  loginHint?: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new GoogleSignInCancelledError()
  clearExpiredRelays()
  const state = crypto.randomUUID()
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${location.origin}${GOOGLE_CALLBACK_PATH}`,
    response_type: "id_token",
    scope: "openid email",
    nonce,
    state,
    prompt: "select_account",
  })
  // Pre-select the locked email in Google's account chooser. A hint only — the commitment check
  // still gates whatever account comes back.
  if (loginHint) params.set("login_hint", loginHint)
  clearRelay(state)
  const popup = window.open(
    `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
    `google-signin-${state}`,
    "width=520,height=640",
  )
  if (!popup) throw new Error("the Google sign-in popup was blocked — allow popups and try again")

  return new Promise<string>((resolve, reject) => {
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      window.removeEventListener("storage", onStorage)
      signal?.removeEventListener("abort", abort)
      clearInterval(poll)
      clearTimeout(timeout)
      clearRelay(state)
      popup.close()
      fn()
    }
    const abort = () => settle(() => reject(new GoogleSignInCancelledError()))
    const consume = () => {
      const result = readResult(state)
      if (!result) return
      if (result.error) {
        return settle(() => reject(new Error(`Google sign-in failed: ${result.error}`)))
      }
      if (result.state !== state) {
        return settle(() => reject(new Error("Google sign-in state mismatch — start over")))
      }
      settle(() => resolve(result.idToken!))
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === `${RESULT_KEY}:${state}`) consume()
    }
    // A live handle (see the module comment) reports closure itself.
    const handleTracksClosure = !window.crossOriginIsolated
    const poll = setInterval(() => {
      consume()
      if (settled) return
      if (handleTracksClosure && popup.closed) {
        return settle(() => reject(new GoogleSignInCancelledError()))
      }
      const since = msSinceAlive(state)
      if (since !== undefined && since > ALIVE_TIMEOUT_MS) {
        settle(() => reject(new GoogleSignInCancelledError()))
      }
    }, POLL_MS)
    const timeout = setTimeout(
      () => settle(() => reject(new Error("Google sign-in timed out — try again"))),
      SIGNIN_TIMEOUT_MS,
    )
    window.addEventListener("storage", onStorage)
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()
  })
}
