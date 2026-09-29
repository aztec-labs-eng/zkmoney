import { INVITE_CODE_RE, INVITE_COOKIE_NAME } from "../../lib/invite/constants"
import type { TrafficSource } from "../../lib/traffic-source/constants"
import { rememberedInviteCode } from "./inviteArrival"
import { trafficSource } from "./trafficSource"

export type BrowserEscapeInputs = {
  href: string
  arrivalCode: string | null
  cookies: string
  source: TrafficSource
}

const validCode = (code: string | null | undefined): code is string =>
  typeof code === "string" && INVITE_CODE_RE.test(code)

function cookieInviteCode(cookies: string): string | null {
  return cookies.match(new RegExp(`(?:^|;\\s*)${INVITE_COOKIE_NAME}=([^;]+)`))?.[1] ?? null
}

/**
 * This page's address for another browser: origin and path, plus the invite code and traffic
 * source this browser holds in memory, storage and cookies. Nothing else from the current address
 * is kept.
 */
export function browserEscapeUrl({
  href,
  arrivalCode,
  cookies,
  source,
}: BrowserEscapeInputs): string {
  const current = new URL(href)
  const escape = new URL(current.origin + current.pathname)
  const code = [arrivalCode, cookieInviteCode(cookies)].find(validCode)
  if (code) escape.searchParams.set("invite", code)
  if (source !== "direct") escape.searchParams.set("utm_source", source)
  return escape.href
}

export function currentBrowserEscapeUrl(): string {
  return browserEscapeUrl({
    href: window.location.href,
    arrivalCode: rememberedInviteCode(),
    cookies: document.cookie,
    source: trafficSource(),
  })
}

/**
 * Adds the escape URL's params to this page's address, which the app's own "Open in browser" menu
 * opens; every other param stays. Returns the undo, which removes only what it added and still
 * holds its value.
 */
export function carryEscapeParams(escapeUrl: string): () => void {
  const address = new URL(window.location.href)
  const added: [string, string][] = []
  for (const [key, value] of new URL(escapeUrl).searchParams) {
    if (address.searchParams.has(key)) continue
    address.searchParams.set(key, value)
    added.push([key, value])
  }
  if (added.length === 0) return () => {}
  window.history.replaceState(window.history.state, "", address)
  return () => {
    const now = new URL(window.location.href)
    for (const [key, value] of added) {
      if (now.searchParams.get(key) === value) now.searchParams.delete(key)
    }
    window.history.replaceState(window.history.state, "", now)
  }
}
