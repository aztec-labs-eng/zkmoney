import { currentDevicePosture, currentIsInAppBrowser } from "@obsidion/passkey-web"
import { currentInAppBrowser } from "./inAppPings"
import type { EscapeMark, InAppBrowser } from "./metrics"

const VIA = "via"
const IN_APP = "in_app"
const CARD_LINK = "in_app_card"
const PHONE_LINK = "phone_link"

const IN_APP_BROWSERS = {
  ios_x: true,
  ios_other: true,
  android_x: true,
  android_other: true,
} satisfies Record<InAppBrowser, true>

const isInAppBrowser = (value: string | null): value is InAppBrowser =>
  value !== null && Object.hasOwn(IN_APP_BROWSERS, value)

/** The app's browser this page is in, when the in-app rule matches it. */
export function currentCardBrowser(): InAppBrowser | undefined {
  return currentIsInAppBrowser() ? currentInAppBrowser() : undefined
}

/** Marks a link from the card shown in `inApp`, so the page it opens counts the arrival. */
export function markCardLink(params: URLSearchParams, inApp: InAppBrowser): void {
  params.set(VIA, CARD_LINK)
  params.set(IN_APP, inApp)
}

/** Marks the laptop help card's link to this page, so the phone that opens it counts the arrival. */
export function markPhoneLink(params: URLSearchParams): void {
  params.set(VIA, PHONE_LINK)
}

/** This page load's mark, kept in memory only: the page never stores an analytics marker. */
let arrival: EscapeMark | undefined

/**
 * Runs once pre-render (main.tsx). A load from the in-app card's link outside an app's browser, or
 * from the laptop help card's link on a phone, is a marked arrival for this page load; the mark
 * leaves the address whatever the browser.
 */
export function captureEscapeArrival(): void {
  const url = new URL(window.location.href)
  const params = url.searchParams
  if (!params.has(VIA) && !params.has(IN_APP)) return
  const via = params.get(VIA)
  if (via === CARD_LINK && !currentIsInAppBrowser()) {
    const from = params.get(IN_APP)
    arrival = isInAppBrowser(from) ? { via: CARD_LINK, in_app: from } : { via: CARD_LINK }
  } else if (via === PHONE_LINK && currentDevicePosture() === "phone") {
    arrival = { via: PHONE_LINK }
  }
  params.delete(VIA)
  params.delete(IN_APP)
  window.history.replaceState(window.history.state, "", url)
}

/** The landing view's mark: a marked arrival, if this page load is one. */
export function arrivalMark(): EscapeMark | undefined {
  return arrival
}

/** The reservation's mark. In an app's browser the name form is reached only by "Try here anyway". */
export function reservationMark(): EscapeMark | undefined {
  const inApp = currentCardBrowser()
  if (inApp) return { via: "try_anyway", in_app: inApp }
  return arrival
}

/** Test hook: the mark lasts a page load, so tests reset it between cases. */
export function resetEscapeArrivalForTests(): void {
  arrival = undefined
}
