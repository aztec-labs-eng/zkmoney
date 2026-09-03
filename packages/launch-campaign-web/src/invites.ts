// Client side of invite links: the signed-in user's links are fetched once and kept in a module
// cache so share buttons can read them synchronously (window.open must stay inside the user
// gesture). When the backend is unreachable (front-end-only dev) callers fall back to the mock
// referral link.

import { useEffect, useReducer, useState } from "react"
import {
  INVITE_CODE_RE,
  INVITE_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_NAME,
  type InviteLinkSourceType,
} from "../lib/invite/constants"
import { DEV_TOOLS_ENABLED, referralLink, type WaitlistUser } from "./mocks"

export interface InviteLinkInfo {
  sourceType: InviteLinkSourceType
  url: string
  ogImageUrl: string | null
}

let cached: InviteLinkInfo[] | null = null
/** Server's word on whether a card may still arrive; false means the bytes are already there or
 * none is coming. */
let cardPending = true
let pending: Promise<InviteLinkInfo[] | null> | null = null

/** Fetches the user's invite links once per session; a failed fetch retries on the next call. */
export function prefetchInviteLinks(): Promise<InviteLinkInfo[] | null> {
  if (cached) return Promise.resolve(cached)
  pending ??= (async () => {
    try {
      const res = await fetch("/api/invites/mine", { headers: { accept: "application/json" } })
      if (!res.ok) return null
      const { links, ogImagePending } = (await res.json()) as {
        links: InviteLinkInfo[]
        ogImagePending?: boolean
      }
      cached = links
      cardPending = ogImagePending ?? true
      return links
    } catch {
      return null
    } finally {
      if (!cached) pending = null
    }
  })()
  return pending
}

const cachedOgCardUrl = () => cached?.find((link) => link.ogImageUrl)?.ogImageUrl ?? null

export interface OgCardState {
  /** URL of the user's generated OG card, null while none is known. */
  url: string | null
  /** True while the card may still arrive; false once it exists or the watch gave up (callers
   * switch to their terminal fallback then, never before). */
  pending: boolean
}

/** Backoff for the card watch. Generation takes ~10s, so the early tries sit close together and
 * the tail stretches out to cover a slow one without a burst of requests. */
const OG_PROBE_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000]

/** Whether the browser can load `url` yet. The cache-buster keeps a failed load from being
 * replayed out of the browser's own image cache on the next try. */
function cardLoads(url: string, attempt: number): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(true)
    img.onerror = () => resolve(false)
    img.src = `${url}${url.includes("?") ? "&" : "?"}v=${attempt}`
  })
}

/**
 * The user's generated OG card. Its address is known from the first links fetch, so this watches
 * the image store directly rather than re-asking the API: the retries land on whatever serves the
 * card (a CDN in production) instead of the backend. Settles when the card loads, when the server
 * says none is coming, or when the watch runs out.
 */
export function useOgCardUrl(): OgCardState {
  const [url, setUrl] = useState<string | null>(cachedOgCardUrl)
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (url) return
    let cancelled = false
    let timer: number | undefined
    let attempt = 0
    const settle = () => {
      if (!cancelled) setSettled(true)
    }
    const later = (run: () => void) => {
      if (attempt >= OG_PROBE_DELAYS_MS.length) return settle()
      timer = window.setTimeout(run, OG_PROBE_DELAYS_MS[attempt++])
    }
    const watch = (candidate: string) => {
      void cardLoads(candidate, attempt).then((ok) => {
        if (cancelled) return
        if (ok) setUrl(candidate)
        else later(() => watch(candidate))
      })
    }
    const start = () => {
      void prefetchInviteLinks().then((links) => {
        if (cancelled) return
        const candidate = links?.find((link) => link.ogImageUrl)?.ogImageUrl ?? null
        if (candidate && !cardPending) return setUrl(candidate)
        if (candidate) return watch(candidate)
        // A reachable server with no card address has generation switched off; an unreachable one
        // is worth asking again.
        if (links) return settle()
        later(start)
      })
    }
    start()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [url])
  return { url, pending: !url && !settled }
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
    document.cookie = `${INVITE_COOKIE_NAME}=${code}; path=/; max-age=${INVITE_COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  }
  url.searchParams.delete("invite")
  window.history.replaceState(null, "", url)
}
