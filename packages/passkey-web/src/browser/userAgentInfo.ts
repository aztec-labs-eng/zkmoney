import { bestEffort } from "@obsidion/core/errors"
import { type TouchSnapshot, iosBehindMacUserAgent } from "./devicePosture.js"

export type OsFamily = "ios" | "macos" | "android" | "windows" | "linux" | "chromeos" | "unknown"
export type BrowserFamily =
  | "safari"
  | "chrome"
  | "firefox"
  | "edge"
  | "samsung"
  | "brave"
  | "unknown"

export type UserAgentInfo = {
  osFamily: OsFamily
  osVersionReported: string
  osVersionFromHints?: true
  architectureReported?: string
  platformFromHints?: true
  browserFamily: BrowserFamily
  browserVersionReported: string
  browserFromHints?: true
}

export type UserAgentSnapshot = TouchSnapshot & {
  userAgentData?: {
    platform?: string
    platformVersion?: string
    architecture?: string
    brands?: readonly { brand: string; version: string }[]
  }
}

export const UNKNOWN = "unknown"

const dotted = (raw: string | undefined) => (raw ? raw.replace(/_/g, ".") : UNKNOWN)

const HINTED_PLATFORMS = ["Android", "macOS", "Windows", "Chrome OS", "Linux"]

const IOS_BROWSER_TOKEN = /(?:CriOS|FxiOS|EdgiOS)\//

const iosSafariVersion = (ua: string) =>
  IOS_BROWSER_TOKEN.test(ua) ? undefined : ua.match(/Version\/(\d+(?:\.\d+)*)/)?.[1]

const IOS_FROZEN_TOKEN_FROM = "26"

function osFrom(
  snapshot: UserAgentSnapshot,
): Pick<
  UserAgentInfo,
  "osFamily" | "osVersionReported" | "osVersionFromHints" | "platformFromHints"
> {
  const ua = snapshot.userAgent
  const hinted = snapshot.userAgentData?.platform
  const hintedVersion = snapshot.userAgentData?.platformVersion || undefined
  const version = (fromUserAgent: string) => ({
    ...(hintedVersion
      ? { osVersionReported: hintedVersion, osVersionFromHints: true as const }
      : { osVersionReported: fromUserAgent }),
    ...(hinted ? { platformFromHints: true as const } : {}),
  })
  const named = hinted !== undefined && HINTED_PLATFORMS.includes(hinted)
  const says = (platform: string, pattern: RegExp) =>
    hinted === platform || (!named && pattern.test(ua))
  const ios = ua.match(/(?:iPhone|iPad|iPod).*?OS (\d+(?:[_.]\d+)*)/)
  if (ios) {
    const safari = iosSafariVersion(ua)
    const release = safari && atLeast(safari, IOS_FROZEN_TOKEN_FROM) ? safari : dotted(ios[1])
    return { osFamily: "ios", osVersionReported: release }
  }
  if (!named && iosBehindMacUserAgent(snapshot)) {
    return { osFamily: "ios", osVersionReported: dotted(iosSafariVersion(ua)) }
  }
  if (says("Android", /Android/)) {
    const m = ua.match(/Android (\d+(?:\.\d+)*)/)
    return { osFamily: "android", ...version(dotted(m?.[1])) }
  }
  if (says("macOS", /Macintosh/)) {
    const m = ua.match(/Mac OS X (\d+(?:[_.]\d+)*)/)
    return { osFamily: "macos", ...version(dotted(m?.[1])) }
  }
  if (says("Windows", /Windows NT/)) {
    const m = ua.match(/Windows NT (\d+(?:\.\d+)*)/)
    return { osFamily: "windows", ...version(dotted(m?.[1])) }
  }
  if (says("Chrome OS", /CrOS/)) {
    const m = ua.match(/CrOS \S+ (\d+(?:\.\d+)*)/)
    return { osFamily: "chromeos", ...version(dotted(m?.[1])) }
  }
  if (says("Linux", /Linux|X11/)) {
    return { osFamily: "linux", ...version(UNKNOWN) }
  }
  return { osFamily: "unknown", osVersionReported: UNKNOWN }
}

const BRAND_FAMILIES: [RegExp, BrowserFamily][] = [
  [/Microsoft Edge/, "edge"],
  [/Brave/, "brave"],
  [/^Google Chrome$/, "chrome"],
  [/Samsung Internet/, "samsung"],
]

const UA_FAMILIES: [RegExp, BrowserFamily][] = [
  [/EdgiOS\/(\d+(?:\.\d+)*)/, "edge"],
  [/Edg\/(\d+(?:\.\d+)*)/, "edge"],
  [/SamsungBrowser\/(\d+(?:\.\d+)*)/, "samsung"],
  [/CriOS\/(\d+(?:\.\d+)*)/, "chrome"],
  [/Chrome\/(\d+(?:\.\d+)*)/, "chrome"],
  [/FxiOS\/(\d+(?:\.\d+)*)/, "firefox"],
  [/Firefox\/(\d+(?:\.\d+)*)/, "firefox"],
  [/Version\/(\d+(?:\.\d+)*).*Safari/, "safari"],
]

function browserFrom(
  snapshot: UserAgentSnapshot,
): Pick<UserAgentInfo, "browserFamily" | "browserVersionReported" | "browserFromHints"> {
  const brands = snapshot.userAgentData?.brands ?? []
  for (const [pattern, family] of BRAND_FAMILIES) {
    const brand = brands.find((b) => pattern.test(b.brand))
    if (brand) {
      return {
        browserFamily: family,
        browserVersionReported: brand.version || UNKNOWN,
        browserFromHints: true,
      }
    }
  }
  for (const [pattern, family] of UA_FAMILIES) {
    const m = snapshot.userAgent.match(pattern)
    if (m) return { browserFamily: family, browserVersionReported: dotted(m[1]) }
  }
  return { browserFamily: "unknown", browserVersionReported: UNKNOWN }
}

export function parseUserAgent(snapshot: UserAgentSnapshot): UserAgentInfo {
  const architecture = snapshot.userAgentData?.architecture || undefined
  return {
    ...osFrom(snapshot),
    ...(architecture ? { architectureReported: architecture } : {}),
    ...browserFrom(snapshot),
  }
}

type NavigatorWithHints = Navigator & {
  userAgentData?: {
    platform?: string
    brands?: readonly { brand: string; version: string }[]
    getHighEntropyValues?: (
      hints: string[],
    ) => Promise<{ platformVersion?: string; architecture?: string }>
  }
}

export async function currentUserAgentInfo(): Promise<UserAgentInfo> {
  if (typeof navigator === "undefined") return parseUserAgent({ userAgent: "" })
  const nav = navigator as NavigatorWithHints
  const hints = nav.userAgentData
  const values = await bestEffort(
    "passkey.clientHintsUnread",
    (async () => hints?.getHighEntropyValues?.(["platformVersion", "architecture"]))(),
  )
  const platformVersion = values?.platformVersion
  const architecture = values?.architecture
  return parseUserAgent({
    userAgent: nav.userAgent ?? "",
    maxTouchPoints: nav.maxTouchPoints,
    userAgentData: hints
      ? { platform: hints.platform, brands: hints.brands, platformVersion, architecture }
      : undefined,
  })
}

export function currentUserAgentInfoSync(): UserAgentInfo {
  if (typeof navigator === "undefined") return parseUserAgent({ userAgent: "" })
  return parseUserAgent({
    userAgent: navigator.userAgent ?? "",
    maxTouchPoints: navigator.maxTouchPoints,
  })
}

export function versionBelow(reported: string, floor: string): boolean {
  if (reported === UNKNOWN) return false
  const a = reported.split(".").map(Number)
  const b = floor.split(".").map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (Number.isNaN(x)) return false
    if (x !== y) return x < y
  }
  return false
}

const STRICT_VERSION = /^\d+(\.\d+){0,2}$/

export function atLeast(version: string, floor: string): boolean {
  if (!STRICT_VERSION.test(version)) return false
  return !versionBelow(version, floor)
}

export const MACOS_SYNCED_COPY_FLOORS = { sequoia: "15.7.5", tahoe: "26.4.1" } as const

export function macosSyncedCopyReadsRight(version: string): boolean {
  return (
    atLeast(version, MACOS_SYNCED_COPY_FLOORS.tahoe) ||
    (atLeast(version, MACOS_SYNCED_COPY_FLOORS.sequoia) && versionBelow(version, "16"))
  )
}

export const MACOS_APPLE_PRF_FLOOR = "15"

export function macosGivesApplePrf(version: string): boolean {
  return atLeast(version, MACOS_APPLE_PRF_FLOOR)
}

export const IOS_PASSKEY_FLOOR = "18.4"

export function iosBelowFloor(
  info: Pick<UserAgentInfo, "osFamily" | "osVersionReported">,
): boolean {
  return info.osFamily === "ios" && versionBelow(info.osVersionReported, IOS_PASSKEY_FLOOR)
}

export function windowsReleaseFromHints(
  info: Pick<UserAgentInfo, "osFamily" | "osVersionReported" | "osVersionFromHints">,
): "10" | "11" | undefined {
  if (info.osFamily !== "windows" || !info.osVersionFromHints) return undefined
  if (atLeast(info.osVersionReported, "13")) return "11"
  return atLeast(info.osVersionReported, "1") ? "10" : undefined
}
