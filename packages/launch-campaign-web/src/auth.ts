// Real backend calls for the Sign in with X flow. Everything else on the
// joined screens still comes from src/mocks until ULT-453 lands.
import { mockUser, tagForHandle, type WaitlistUser } from "./mocks"

interface SessionResponse {
  user: {
    name: string
    image?: string | null
    handle?: string | null
    inviteCountGeneral?: number | null
    inviteCountShareOnX?: number | null
  }
}

/**
 * Starts the X OAuth flow: asks the backend for the authorization URL and
 * navigates to it. Resolves only on failure paths (the success path unloads
 * the page); throws when the backend is unreachable or rejects.
 */
export async function startSignInWithX(): Promise<void> {
  const res = await fetch("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "twitter",
      // ?joined=1 marks the successful return leg so the boot session check
      // shows the signing-in state instead of flashing the landing page.
      callbackURL: "/?joined=1",
      errorCallbackURL: "/?join-error=1",
    }),
  })
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`)
  const { url } = (await res.json()) as { url?: string }
  if (!url) throw new Error("sign-in response missing redirect url")
  window.location.assign(url)
}

/** Saves the notification contact email on the signed-in user (the
 * "Add your email" modal); rejected without a session. */
export async function saveContactEmail(email: string): Promise<void> {
  const res = await fetch("/api/auth/update-user", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contactEmail: email }),
  })
  if (!res.ok) throw new Error(`saving contact email failed: ${res.status}`)
}

/**
 * Current backend session as a WaitlistUser, null when signed out. Throws on
 * network/server failure so callers can tell "no session" from "backend
 * unreachable" (front-end-only dev keeps its localStorage behavior then).
 */
export async function fetchSessionUser(): Promise<WaitlistUser | null> {
  const res = await fetch("/api/auth/get-session", { headers: { accept: "application/json" } })
  if (!res.ok) throw new Error(`get-session failed: ${res.status}`)
  const session = (await res.json()) as SessionResponse | null
  if (!session) return null
  const handle = session.user.handle || session.user.name
  return {
    handle,
    tag: tagForHandle(handle),
    avatarUrl: session.user.image || mockUser.avatarUrl,
    inviteCountGeneral: session.user.inviteCountGeneral ?? 0,
    inviteCountShareOnX: session.user.inviteCountShareOnX ?? 0,
  }
}
