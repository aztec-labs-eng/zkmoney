import { currentUserAgentInfoSync, type OsFamily, type UserAgentInfo } from "./userAgentInfo.js"

/**
 * An iOS browser that names no known family: an app's own web view (X, Instagram, ...), where
 * passkeys fail at once. Apps that open Safari's own view send Safari's user agent and pass.
 */
export function isIosInAppBrowser(
  info: Pick<UserAgentInfo, "osFamily" | "browserFamily">,
): boolean {
  return info.osFamily === "ios" && info.browserFamily === "unknown"
}

/**
 * A link that opens `url` in the phone's browser: Safari on iOS, Chrome on Android. Whether it
 * works is up to the app hosting the page, so callers keep a manual way out beside it. Built
 * from the parsed URL, without user info or fragment.
 */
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

/** The live browser's answer from its user-agent string alone. */
export function currentIsIosInAppBrowser(): boolean {
  return isIosInAppBrowser(currentUserAgentInfoSync())
}

/** The way out for this device: on Android, or in an iOS in-app browser; nothing elsewhere. */
export function currentOpenInBrowserHref(url: string): string | undefined {
  const info = currentUserAgentInfoSync()
  if (info.osFamily !== "android" && !isIosInAppBrowser(info)) return undefined
  return openInBrowserHref(url, info.osFamily)
}
