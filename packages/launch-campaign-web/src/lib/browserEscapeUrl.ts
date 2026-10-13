import { INVITE_CODE_RE, inviteCodeFromCookies } from "../../lib/invite/constants"
import type { TrafficSource } from "../../lib/traffic-source/constants"
import { currentCardBrowser, markCardLink, markPhoneLink } from "./escapeMark"
import { rememberedInviteCode } from "./inviteArrival"
import type { InAppBrowser } from "./metrics"
import { trafficSource } from "./trafficSource"

type BrowserEscapeInputs = {
  href: string
  arrivalCode: string | null
  cookies: string
  source: TrafficSource
  /** The app's browser the card is shown in; absent outside one. */
  inApp?: InAppBrowser
}

const validCode = (code: string | null | undefined): code is string =>
  typeof code === "string" && INVITE_CODE_RE.test(code)

/**
 * This page's address for another browser: origin and path, plus the invite code and traffic
 * source this browser holds in memory, storage and cookies, and, from an app's browser, the mark
 * that counts the arrival. Nothing else from the current address is kept.
 */
export function browserEscapeUrl({
  href,
  arrivalCode,
  cookies,
  source,
  inApp,
}: BrowserEscapeInputs): string {
  const current = new URL(href)
  const escape = new URL(current.origin + current.pathname)
  const code = [arrivalCode, inviteCodeFromCookies(cookies)].find(validCode)
  if (code) escape.searchParams.set("invite", code)
  if (source !== "direct") escape.searchParams.set("utm_source", source)
  if (inApp) markCardLink(escape.searchParams, inApp)
  return escape.href
}

/**
 * The live page's address for another browser. `marked: false` leaves the card's mark out, for a
 * card whose address stays in this browser: a Chrome told to update, not to leave.
 */
export function currentBrowserEscapeUrl({ marked = true }: { marked?: boolean } = {}): string {
  return browserEscapeUrl({
    href: window.location.href,
    arrivalCode: rememberedInviteCode(),
    cookies: document.cookie,
    source: trafficSource(),
    inApp: marked ? currentCardBrowser() : undefined,
  })
}

/** This page's address for the visitor's phone, from the laptop help card. */
export function currentPhoneLinkUrl(): string {
  const url = new URL(
    browserEscapeUrl({
      href: window.location.href,
      arrivalCode: rememberedInviteCode(),
      cookies: document.cookie,
      source: trafficSource(),
    }),
  )
  markPhoneLink(url.searchParams)
  return url.href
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
