import { LANDING_ATTRIBUTION_VALUES } from "@obsidion/core/constants"
import { bestEffortSync } from "@obsidion/core/errors"
import { currentIsInAppBrowser, currentIsXInAppBrowser } from "@obsidion/passkey-web"
import { PAST_USER_PARAM } from "@obsidion/wallet-features/flows/registration/pastUserCheck"
import { deviceStorage } from "../platform/storage/rollupStorage"

export const CHANNELS = [
  "paylink",
  "ticket",
  "request_link",
  "split_link",
  "pay_page",
  "invite",
  "site",
  "welcome_back",
  "none",
] as const
export type Channel = (typeof CHANNELS)[number]

export const TRAFFIC_SOURCES = [
  "email",
  "x-post",
  "x-ads",
  "search",
  "telegram",
  "discord",
  "reddit",
  "other",
  "direct",
] as const
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number]

type LandingDetails = Partial<Record<keyof typeof LANDING_ATTRIBUTION_VALUES, string>>
export type Attribution = LandingDetails & { channel: Channel; source: TrafficSource }

const UTM_DETAILS = ["utm_medium", "utm_campaign", "utm_content"] as const
const NO_ATTRIBUTION: Attribution = { channel: "none", source: "direct" }

const REFERRER_SOURCES: readonly [TrafficSource, RegExp][] = [
  ["x-post", /^((www|mobile)\.)?(x|twitter)\.com$|^t\.co$/],
  ["search", /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|yahoo\.com)$/],
  ["telegram", /(^|\.)(t\.me|telegram\.org|telegram\.me)$/],
  ["discord", /(^|\.)(discord\.com|discordapp\.com|discord\.gg)$/],
  ["reddit", /(^|\.)reddit\.com$/],
]
const OWN_HOST = /(^|\.)zk\.money$|^localhost$/

function isTagged(value: string | null): value is Exclude<TrafficSource, "direct"> {
  return value !== "direct" && (TRAFFIC_SOURCES as readonly (string | null)[]).includes(value)
}

function referrerHost(referrer: string): string | undefined {
  try {
    return new URL(referrer).hostname
  } catch {
    return undefined
  }
}

function referrerSource(host: string | undefined): TrafficSource {
  if (!host || OWN_HOST.test(host)) return "direct"
  return REFERRER_SOURCES.find(([, pattern]) => pattern.test(host))?.[0] ?? "other"
}

function approvedDetails(input: Partial<Record<keyof LandingDetails, unknown>>): LandingDetails {
  const details: LandingDetails = {}
  for (const key of Object.keys(LANDING_ATTRIBUTION_VALUES) as (keyof LandingDetails)[]) {
    const value = input[key]
    const approved: readonly string[] = LANDING_ATTRIBUTION_VALUES[key]
    if (typeof value === "string" && approved.includes(value)) details[key] = value
  }
  return details
}

function cleanUtm(value: string | null): string | undefined {
  return value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 64)
}

function channelOf(url: URL): Channel {
  const via = url.searchParams.get("via")
  if (via === "welcome_back") return via
  const path = url.pathname.replace(/\/+$/, "")
  if (path === "/link" || path === "/p") return "paylink"
  if (path === "/request" || path === "/r") return "request_link"
  if (path === "/split") return "split_link"
  if (path.startsWith("/pay/")) return "pay_page"
  if (url.searchParams.has("invite")) return "invite"
  if (url.searchParams.has(PAST_USER_PARAM)) return "welcome_back"
  if (via === "site") return "site"
  return "none"
}

export function attribution(href: string, referrer: string, inX = false): Attribution {
  return readVisit(href, referrer, inX).current
}

function readVisit(href: string, referrer: string, inX: boolean) {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return { current: NO_ATTRIBUTION, taggedUrl: false, externalReferrer: false }
  }
  const utm = url.searchParams.get("utm_source")
  const referringHost = referrerHost(referrer)
  const host = url.searchParams.get("ref") || referringHost
  const tagged = isTagged(utm) ? utm : utm && utm !== "direct" ? "other" : referrerSource(host)
  const current: Attribution = {
    channel: channelOf(url),
    source: tagged === "direct" && inX ? "x-post" : tagged,
    ...approvedDetails({
      utm_medium: cleanUtm(url.searchParams.get("utm_medium")),
      utm_campaign: cleanUtm(url.searchParams.get("utm_campaign")),
      utm_content: cleanUtm(url.searchParams.get("utm_content")),
      referring_domain: referringHost?.toLowerCase().replace(/^www\./, ""),
    }),
  }
  const taggedUrl = ["ref", "utm_source", ...UTM_DETAILS].some((key) => url.searchParams.has(key))
  return { current, taggedUrl, externalReferrer: !!referringHost && !OWN_HOST.test(referringHost) }
}

const STORAGE_KEY = "webwallet.attribution"
export const ATTRIBUTION_TTL_MS = 60 * 60 * 1000

function readStored(now: number): (Attribution & { at: number }) | undefined {
  const raw = bestEffortSync("storage.unavailable", () => deviceStorage.getItem(STORAGE_KEY), null)
  if (!raw) return
  try {
    const stored = JSON.parse(raw) as Attribution & { at: number }
    const { channel, source, at } = stored
    if (typeof at !== "number" || !(now - at < ATTRIBUTION_TTL_MS)) return
    if (!CHANNELS.includes(channel) || !TRAFFIC_SOURCES.includes(source)) return
    return { channel, source, at, ...approvedDetails(stored) }
  } catch {
    return undefined
  }
}

function store(value: Attribution, now: number): void {
  bestEffortSync(
    "storage.unavailable",
    () => deviceStorage.setItem(STORAGE_KEY, JSON.stringify({ ...value, at: now })),
    undefined,
  )
}

export interface Landing {
  attribution(): Attribution
  withSource(url: string): string
  stamp(): void
  markTicket(now: number): void
}

export function captureLanding(now: number): Landing {
  const { current, taggedUrl, externalReferrer } = readVisit(
    window.location.href,
    document.referrer,
    currentIsXInAppBrowser(),
  )
  const previous = readStored(now)
  const { at, ...stored } = previous ?? { ...NO_ATTRIBUTION, at: now }
  const { channel, source, ...details } = current
  const navigation = performance.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined
  const sameReferrerOnReload =
    navigation?.type === "reload" && details.referring_domain === stored.referring_domain
  const keepDetails = !taggedUrl && (!externalReferrer || sameReferrerOnReload)
  let landing: Attribution = {
    ...(keepDetails ? stored : {}),
    ...details,
    channel: channel === "none" || stored.channel === "welcome_back" ? stored.channel : channel,
    source: source !== "direct" ? source : stored.source,
  }
  if (channel !== "none" || source !== "direct") store(landing, now)
  else if (!keepDetails && (previous || Object.keys(details).length)) store(landing, at)
  const withSource = (url: string): string => {
    const via = landing.channel === "site" || landing.channel === "welcome_back"
    if (landing.source === "direct" && !via && !UTM_DETAILS.some((key) => landing[key])) return url
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return url
    }
    const params = parsed.searchParams
    if (
      (!params.has("utm_source") || params.get("utm_source") === landing.source) &&
      !UTM_DETAILS.some((key) => params.has(key))
    ) {
      for (const key of UTM_DETAILS) {
        const value = landing[key]
        if (value) params.set(key, value)
      }
    }
    if (landing.source !== "direct" && !params.has("utm_source"))
      params.set("utm_source", landing.source)
    if (via && (!params.has("via") || landing.channel === "welcome_back"))
      params.set("via", landing.channel)
    const href = parsed.toString()
    return href === new URL(url).toString() ? url : href
  }
  const stamp = (): void => {
    if (!currentIsInAppBrowser()) return
    const href = withSource(window.location.href)
    if (href !== window.location.href) window.history.replaceState(window.history.state, "", href)
  }
  stamp()
  return {
    attribution: () => landing,
    withSource,
    stamp,
    markTicket(at) {
      if (landing.channel !== "welcome_back") landing = { ...landing, channel: "ticket" }
      store(landing, at)
    },
  }
}
