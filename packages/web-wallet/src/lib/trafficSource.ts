import { bestEffortSync } from "@obsidion/core/errors"
import { currentIsInAppBrowser, currentIsXInAppBrowser } from "@obsidion/passkey-web"
import { PAST_USER_PARAM } from "@obsidion/wallet-features/flows/registration/pastUserCheck"
import { deviceStorage } from "../platform/storage/rollupStorage"

/**
 * The link a visitor arrived on. `ticket` is a payment link that pays for the account; `site` is
 * a link on zk.money's own website (marketing-web); `welcome_back` is a link that opens the
 * past-user check.
 */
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

/** Where the visit came from: a known utm_source, else the referrer's site. */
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

export type Attribution = { channel: Channel; source: TrafficSource }

const NO_ATTRIBUTION: Attribution = { channel: "none", source: "direct" }

const REFERRER_SOURCES: readonly [TrafficSource, RegExp][] = [
  ["x-post", /^((www|mobile)\.)?(x|twitter)\.com$|^t\.co$/],
  ["search", /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|yahoo\.com)$/],
  ["telegram", /(^|\.)(t\.me|telegram\.org|telegram\.me)$/],
  ["discord", /(^|\.)(discord\.com|discordapp\.com|discord\.gg)$/],
  ["reddit", /(^|\.)reddit\.com$/],
]
/** zk.money's own hosts hand a visit on; they are not where it came from. */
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

function channelOf(url: URL): Channel {
  const via = url.searchParams.get("via")
  // The wallet's own hand-off names a welcome-back visit, whatever link it carries.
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

/**
 * The link from the path, the source from a known utm_source, else the referrer. An unknown
 * utm_source is still a tagged visit, so it counts as `other`. `ref` is the referrer's host as a
 * hop that became the referrer saw it (marketing-web). `inX`: X's own browser, which can send no
 * referrer. Only the resolved values leave this function.
 */
export function attribution(href: string, referrer: string, inX = false): Attribution {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return NO_ATTRIBUTION
  }
  const utm = url.searchParams.get("utm_source")
  const host = url.searchParams.get("ref") || referrerHost(referrer)
  const tagged = isTagged(utm) ? utm : utm && utm !== "direct" ? "other" : referrerSource(host)
  return { channel: channelOf(url), source: tagged === "direct" && inX ? "x-post" : tagged }
}

const STORAGE_KEY = "webwallet.attribution"
/** A visit within this long of the last tagged one keeps its channel and source. */
export const ATTRIBUTION_TTL_MS = 60 * 60 * 1000

function readStored(now: number): Attribution {
  const raw = bestEffortSync("storage.unavailable", () => deviceStorage.getItem(STORAGE_KEY), null)
  if (!raw) return NO_ATTRIBUTION
  try {
    const { channel, source, at } = JSON.parse(raw) as Attribution & { at: number }
    if (!(now - at < ATTRIBUTION_TTL_MS)) return NO_ATTRIBUTION
    if (!CHANNELS.includes(channel) || !TRAFFIC_SOURCES.includes(source)) return NO_ATTRIBUTION
    return { channel, source }
  } catch {
    return NO_ATTRIBUTION
  }
}

function store(value: Attribution, now: number): void {
  // Unstored attribution lasts the page.
  bestEffortSync(
    "storage.unavailable",
    () => deviceStorage.setItem(STORAGE_KEY, JSON.stringify({ ...value, at: now })),
    undefined,
  )
}

/** The visit's landing, captured once per page before routing. The wallet's entry holds it. */
export interface Landing {
  attribution(): Attribution
  /**
   * `url` with the landing's source as its utm_source and a website or welcome-back landing's
   * channel as its `via`, each unless it has one. An app's browser keeps its storage and referrer
   * to itself, so the phone's browser sees only what the link carries.
   */
  withSource(url: string): string
  /** Puts the landing's source in the address bar, which an app's own Open in browser menu opens. */
  stamp(): void
  /** A payment link turned out to pay for the account. A welcome-back visit keeps its channel. */
  markTicket(now: number): void
}

/**
 * Runs once before routing, which can drop the landing URL's query on a redirect. Each field this
 * visit leaves untagged keeps the value from a visit in the last hour, so a reload or a second tab
 * stays attributed. A welcome-back visit keeps its channel for that hour: the paylink, website
 * link or ticket its signup passes through is part of it.
 */
export function captureLanding(now: number): Landing {
  const current = attribution(window.location.href, document.referrer, currentIsXInAppBrowser())
  const stored = readStored(now)
  let landing: Attribution = {
    channel:
      current.channel === "none" || stored.channel === "welcome_back"
        ? stored.channel
        : current.channel,
    source: current.source !== "direct" ? current.source : stored.source,
  }
  // Only a tagged visit restarts the hour; untagged visits read it without extending it.
  if (current.channel !== "none" || current.source !== "direct") store(landing, now)
  const withSource = (url: string): string => {
    const via = landing.channel === "site" || landing.channel === "welcome_back"
    if (landing.source === "direct" && !via) return url
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return url
    }
    const params = parsed.searchParams
    if (landing.source !== "direct" && !params.has("utm_source"))
      params.set("utm_source", landing.source)
    // A website link's `via=site` gives way to the welcome-back visit it started.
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
