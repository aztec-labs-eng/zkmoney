// Client side of invite links: the signed-in user's links are fetched once and kept in a module
// cache so share buttons can read them synchronously (window.open must stay inside the user
// gesture). When the backend is unreachable (front-end-only dev) callers fall back to the mock
// referral link.

import { useEffect, useReducer, useState } from "react"
import {
  INVITE_CODE_RE,
  INVITE_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_NAME,
  INVITE_TAG_PATH_PREFIX,
  type InviteLinkSourceType,
} from "../lib/invite/constants"
import { DEV_TOOLS_ENABLED, referralLink, type WaitlistUser } from "./mocks"
import { CAMPAIGN_BASE_PATH, sitePath } from "../lib/sitePath"

export interface InviteLinkInfo {
  sourceType: InviteLinkSourceType
  url: string
  ogImageUrl: string | null
}

let cached: InviteLinkInfo[] | null = null
let pending: Promise<InviteLinkInfo[] | null> | null = null
// Bumped by a reset, so a fetch that was in flight for the previous account is dropped when it lands.
let generation = 0

/** Drops the cached links: they belong to the account that fetched them, and a different one has
 * signed in. A fetch still in flight is dropped with them. */
export function resetInviteLinks(): void {
  cached = null
  pending = null
  generation++
}

/** Fetches the user's invite links once per session; a failed fetch retries on the next call. */
export function prefetchInviteLinks(): Promise<InviteLinkInfo[] | null> {
  if (cached) return Promise.resolve(cached)
  if (pending) return pending
  const asked = generation
  pending = (async () => {
    try {
      const res = await fetch(sitePath("/api/invites/mine"), {
        headers: { accept: "application/json" },
      })
      if (!res.ok) return null
      const { links } = (await res.json()) as { links: InviteLinkInfo[] }
      if (asked !== generation) return null
      cached = links
      return links
    } catch {
      return null
    } finally {
      if (asked === generation && !cached) pending = null
    }
  })()
  return pending
}

export interface InviteUrlState {
  /** The share URL; "" until one is available. */
  url: string
  /** True only once url attributes sign-ups (or is the explicit front-end-only dev fallback). */
  ready: boolean
}

/**
 * The user's share URL for a source type. Share and copy controls MUST stay disabled while
 * !ready: a made-up fallback link carries no invite code, so a sign-up through it would never
 * credit the inviter. Only front-end-only dev (dev tools on, backend unreachable) falls back to
 * the mock link; a reachable backend that hasn't answered yet keeps retrying while mounted.
 */
export function useInviteUrl(
  sourceType: InviteLinkSourceType,
  user: WaitlistUser | null,
): InviteUrlState {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const attempt = () => {
      void prefetchInviteLinks().then((links) => {
        if (cancelled) return
        if (links) bump()
        else {
          setFailed(true)
          if (!DEV_TOOLS_ENABLED) timer = window.setTimeout(attempt, 4000)
        }
      })
    }
    attempt()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const real = cached?.find((link) => link.sourceType === sourceType)?.url
  if (real) return { url: real, ready: true }
  if (failed && DEV_TOOLS_ENABLED && user) {
    return { url: `https://${referralLink(user)}`, ready: true }
  }
  return { url: "", ready: false }
}

/** Link form shown to the user (the copy still uses the full URL). */
export function displayInviteUrl(url: string): string {
  return url.replace(/^https?:\/\//, "")
}

/** The public form of an invite link: the link's base (the dedicated invite domain, or the
 * campaign's /invite path locally) with `@{tag}` as the last segment instead of the code. The
 * server resolves the tag back to the owner's general-invite link, so attribution still rides the
 * coded cookie; the prefix keeps a tag that spells a code from resolving as one. */
export function tagInviteUrl(linkUrl: string, handle: string): string {
  return linkUrl.replace(/[^/]+$/, `${INVITE_TAG_PATH_PREFIX}${encodeURIComponent(handle)}`)
}

/**
 * Cross-host attribution fallback: the invite landing page redirects here with ?invite=<code>.
 * Re-setting the cookie first-party covers deployments where the landing page's own cookie can't
 * span the invite and app hosts.
 */
let inviteArrivalSeen = false

/** Whether this page load arrived through an invite landing redirect (?invite=<code>), read by
 * the landing-view ping after captureInviteParam has stripped the param. */
export function arrivedViaInvite(): boolean {
  return inviteArrivalSeen
}

export function captureInviteParam(): void {
  const url = new URL(window.location.href)
  const code = url.searchParams.get("invite")
  if (!code) return
  inviteArrivalSeen = true
  if (INVITE_CODE_RE.test(code)) {
    document.cookie = `${INVITE_COOKIE_NAME}=${code}; path=${CAMPAIGN_BASE_PATH}; max-age=${INVITE_COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  }
  url.searchParams.delete("invite")
  window.history.replaceState(null, "", url)
}
