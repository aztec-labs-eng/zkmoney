import { bestEffortSync } from "@obsidion/core/errors"
import type { PasskeyPlatformAuthenticator } from "@obsidion/core/passkeyTelemetry"
import { currentDevicePosture } from "./devicePosture.js"
import { isBlockedPromptError } from "../ceremony/passkeyCeremony.js"
import { IN_APP_BROWSER_REFUSAL, NO_AUTHENTICATOR_REFUSAL } from "../refusals/refusalCopy.js"
import {
  currentUserAgentInfoSync,
  type OsFamily,
  type UserAgentInfo,
  versionBelow,
} from "./userAgentInfo.js"

export function isIosInAppBrowser(
  info: Pick<UserAgentInfo, "osFamily" | "browserFamily">,
): boolean {
  return info.osFamily === "ios" && info.browserFamily === "unknown"
}

export const ANDROID_CHROME_WEBVIEW_FLOOR = "141"

export const PLAY_STORE_CHROME_URL =
  "https://play.google.com/store/apps/details?id=com.android.chrome"

export function isStaleAndroidChrome(
  info: Pick<UserAgentInfo, "osFamily" | "browserFamily" | "browserVersionReported">,
): boolean {
  return (
    info.osFamily === "android" &&
    info.browserFamily === "chrome" &&
    versionBelow(info.browserVersionReported, ANDROID_CHROME_WEBVIEW_FLOOR)
  )
}

function brandNames(brands: unknown): string[] {
  if (!Array.isArray(brands)) return []
  const names: string[] = []
  for (const entry of brands) {
    const brand = bestEffortSync(
      "unknown",
      () => (entry as { brand?: unknown } | null)?.brand,
      undefined,
    )
    if (typeof brand === "string") names.push(brand)
  }
  return names
}

export type BrandEvidence = "webview" | "chrome" | "other" | "none"

export function brandEvidence(brands: unknown): BrandEvidence {
  const names = brandNames(brands)
  if (names.includes("Android WebView")) return "webview"
  if (names.includes("Google Chrome")) return "chrome"
  return names.length > 0 ? "other" : "none"
}

export function openInBrowserHref(url: string, osFamily: OsFamily): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  const scheme = parsed.protocol.slice(0, -1)
  if (scheme !== "https" && scheme !== "http") return undefined
  const target = `${parsed.host}${parsed.pathname}${parsed.search}`
  if (osFamily === "ios") return `x-safari-${scheme}://${target}`
  if (osFamily === "android") {
    return `intent://${target}#Intent;scheme=${scheme};package=com.android.chrome;end`
  }
  return undefined
}

function isHomeScreenWebApp(): boolean {
  return (globalThis.navigator as { standalone?: boolean } | undefined)?.standalone === true
}

function isTelegramWebView(): boolean {
  return (globalThis as { TelegramWebviewProxy?: unknown }).TelegramWebviewProxy !== undefined
}

export function currentIsIosInAppBrowser(): boolean {
  const info = currentUserAgentInfoSync()
  const inApp = isIosInAppBrowser(info) || (info.osFamily === "ios" && isTelegramWebView())
  return inApp && !isHomeScreenWebApp()
}

type NavigatorWithBrands = Navigator & {
  userAgentData?: { brands?: readonly { brand: string; version: string }[] }
}

function currentBrands(): unknown {
  return (globalThis.navigator as NavigatorWithBrands | undefined)?.userAgentData?.brands
}

export type InAppUpFront = "leave" | "leave-or-update"

export function currentInAppUpFront(): InAppUpFront | undefined {
  const info = currentUserAgentInfoSync()
  if (info.osFamily !== "android") return currentIsIosInAppBrowser() ? "leave" : undefined
  if (/;\s*wv\)/.test(globalThis.navigator?.userAgent ?? "")) return "leave"
  if (currentDevicePosture() !== "phone") return undefined
  const brands = brandEvidence(currentBrands())
  if (brands === "webview") return "leave"
  if (!isStaleAndroidChrome(info) || brands === "chrome") return undefined
  return brands === "none" ? "leave-or-update" : "leave"
}

export function currentIsInAppBrowser(): boolean {
  return currentInAppUpFront() !== undefined
}

export function currentOpenInBrowserHref(url: string): string | undefined {
  const info = currentUserAgentInfoSync()
  if (info.osFamily !== "android" && !currentIsIosInAppBrowser()) return undefined
  return openInBrowserHref(url, info.osFamily)
}

export function currentIsXInAppBrowser(): boolean {
  const userAgent = globalThis.navigator?.userAgent ?? ""
  const xIphone = currentIsIosInAppBrowser() && /\bTwitter for iPhone\b/.test(userAgent)
  const xAndroid =
    currentUserAgentInfoSync().osFamily === "android" && /\bTwitterAndroid\b/.test(userAgent)
  return xIphone || xAndroid
}

export function currentAppDropsOpenLink(): boolean {
  return currentIsXInAppBrowser()
}

export function inAppBrowserRefusal(
  err: unknown,
  platformAuthenticator?: PasskeyPlatformAuthenticator,
): { name: string } | undefined {
  const { name } = (err ?? {}) as { name?: unknown }
  if (name === "NotSupportedError") return { name }
  if (name === "NotAllowedError" && currentIsIosInAppBrowser())
    return { name: IN_APP_BROWSER_REFUSAL }
  const ios = currentUserAgentInfoSync().osFamily === "ios"
  if (platformAuthenticator === "no" && ios && isBlockedPromptError(err))
    return { name: NO_AUTHENTICATOR_REFUSAL }
  return undefined
}
