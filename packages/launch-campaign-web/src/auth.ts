// Real backend calls for the campaign account (src/registration/campaignAccount.ts signs in via
// better-auth's siwe plugin — no OAuth redirect, so there is no return-leg URL to build here).
// Everything else on the joined screens still comes from src/mocks until ULT-453 lands.
import { hasCurrentCampaignSession } from "./registration/campaignSession"
import { mockUser, tagForHandle, type WaitlistUser } from "./mocks"
import type { SessionUser } from "./registration/campaignAccount"
import { sitePath } from "../lib/sitePath"

interface SessionResponse {
  user: SessionUser
}

/**
 * A session's user as the joined screens take it. A signed-in user who hasn't reserved a name yet
 * has no `handle`; the siwe plugin's `name` is the raw wallet address, never a tag. "No handle" is
 * "not on the waitlist" (pick a name), never the address rendered as the tag.
 */
export function toWaitlistUser(user: SessionUser | null | undefined): WaitlistUser | null {
  // Absent as well as nameless: the endpoints that produce one do not all echo a user back, and a
  // caller with its own fallback must reach it rather than die on the way.
  if (!user?.handle) return null
  return {
    handle: user.handle,
    tag: tagForHandle(user.handle),
    avatarUrl: user.image || mockUser.avatarUrl,
    inviteCountGeneral: user.inviteCountGeneral ?? 0,
    inviteCountShareOnX: user.inviteCountShareOnX ?? 0,
    tagEarned: user.tagEarned === true,
  }
}

/** Saves the notification contact email on the signed-in user (the
 * "Add your email" modal); rejected without a session. */
export async function saveContactEmail(email: string): Promise<void> {
  const res = await fetch(sitePath("/api/auth/update-user"), {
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
  if (!hasCurrentCampaignSession()) return null
  const res = await fetch(sitePath("/api/auth/get-session"), {
    headers: { accept: "application/json" },
  })
  if (!res.ok) throw new Error(`get-session failed: ${res.status}`)
  // A signed-out answer is not always `null`: an expired or unrecognized cookie comes back as a
  // session object carrying no user, and reading a handle off that takes the app down on load.
  const session = (await res.json()) as Partial<SessionResponse> | null
  return session?.user ? toWaitlistUser(session.user) : null
}
