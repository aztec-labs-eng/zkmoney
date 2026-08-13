// Client side of invite links: the signed-in user's links are fetched once and kept in a module
// cache so share buttons can read them synchronously (window.open must stay inside the user
// gesture). When the backend is unreachable (front-end-only dev) callers fall back to the mock
// referral link.

import { useEffect, useReducer } from "react"
import {
  INVITE_CODE_RE,
  INVITE_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_NAME,
  type InviteLinkSourceType,
} from "../lib/invite/constants"
import { referralLink, type WaitlistUser } from "./mocks"

export interface InviteLinkInfo {
  code: string
  sourceType: InviteLinkSourceType
  url: string
  ogImageUrl: string | null
}

let cached: InviteLinkInfo[] | null = null
let pending: Promise<InviteLinkInfo[] | null> | null = null

/** Fetches the user's invite links once per session; a failed fetch retries on the next call. */
export function prefetchInviteLinks(): Promise<InviteLinkInfo[] | null> {
  if (cached) return Promise.resolve(cached)
  pending ??= (async () => {
    try {
      const res = await fetch("/api/invites/mine", { headers: { accept: "application/json" } })
      if (!res.ok) return null
      const { links } = (await res.json()) as { links: InviteLinkInfo[] }
      cached = links
      return links
    } catch {
      return null
    } finally {
      if (!cached) pending = null
    }
  })()
  return pending
}

/** Cached share URL for a source type, falling back to the mock link. */
export function inviteUrlFor(sourceType: InviteLinkSourceType, user: WaitlistUser | null): string {
  const real = cached?.find((link) => link.sourceType === sourceType)?.url
  return real ?? (user ? `https://${referralLink(user)}` : "")
}

/** inviteUrlFor as a hook: kicks the fetch on mount and re-renders when the links arrive. */
export function useInviteUrl(sourceType: InviteLinkSourceType, user: WaitlistUser | null): string {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    void prefetchInviteLinks().then((links) => links && bump())
  }, [])
  return inviteUrlFor(sourceType, user)
}

/** Link form shown to the user (the copy still uses the full URL). */
export function displayInviteUrl(url: string): string {
  return url.replace(/^https?:\/\//, "")
}

/**
 * Cross-host attribution fallback: the invite landing page redirects here with ?invite=<code>.
 * Re-setting the cookie first-party covers deployments where the landing page's own cookie can't
 * span the invite and app hosts.
 */
export function captureInviteParam(): void {
  const url = new URL(window.location.href)
  const code = url.searchParams.get("invite")
  if (!code) return
  if (INVITE_CODE_RE.test(code)) {
    document.cookie = `${INVITE_COOKIE_NAME}=${code}; path=/; max-age=${INVITE_COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  }
  url.searchParams.delete("invite")
  window.history.replaceState(null, "", url)
}
