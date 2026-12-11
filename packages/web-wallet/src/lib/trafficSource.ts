import { bestEffortSync } from "@obsidion/core/errors"
import { currentIsInAppBrowser, currentIsXInAppBrowser } from "@obsidion/passkey-web"
import { deviceStorage } from "../platform/storage/rollupStorage"

/**
 * The link a visitor arrived on. `ticket` is a payment link that pays for the account; `site` is
 * a link on zk.money's own website (marketing-web).
 */
export const CHANNELS = [
  "paylink",
  "ticket",
  "request_link",
  "split_link",
  "pay_page",
  "invite",
  "site",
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
  "partner",
  "creator",
  "newsletter",
  "podcast",
  "brave-ads",
  "other",
  "direct",
] as const
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number]

/**
 * The campaign a link names in its utm_campaign. A tag off this list is `other`, so no link can
 * carry a value of its own that would tie an account to it. `none` is a visit with no tag.
 */
export const CAMPAIGNS = [
  "relaunch",
  "past-users",
  "railgun",
  "privacy-pools",
  "privacy-protocols",
  "eth-payments",
  "other",
  "none",
] as const
export type Campaign = (typeof CAMPAIGNS)[number]

export type Attribution = { channel: Channel; source: TrafficSource; campaign: Campaign }

const NO_ATTRIBUTION: Attribution = { channel: "none", source: "direct", campaign: "none" }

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

function campaignOf(tag: string | null): Campaign {
  if (!tag || tag === "none") return "none"
  return CAMPAIGNS.find((campaign) => campaign === tag) ?? "other"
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
  const path = url.pathname.replace(/\/+$/, "")
  if (path === "/link" || path === "/p") return "paylink"
  if (path === "/request" || path === "/r") return "request_link"
  if (path === "/split") return "split_link"
  if (path.startsWith("/pay/")) return "pay_page"
  if (url.searchParams.has("invite")) return "invite"
  if (url.searchParams.get("via") === "site") return "site"
  return "none"
}

/**
 * The link from the path, the source from a known utm_source, else the referrer, and the campaign
 * from a known utm_campaign. An unknown utm_source or utm_campaign is still a tagged visit, so it
 * counts as `other`. `ref` is the referrer's host as a hop that became the referrer saw it
 * (marketing-web). `inX`: X's own browser, which can send no referrer. Only the resolved values
 * leave this function.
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
  return {
    channel: channelOf(url),
    source: tagged === "direct" && inX ? "x-post" : tagged,
    campaign: campaignOf(url.searchParams.get("utm_campaign")),
  }
}

const STORAGE_KEY = "webwallet.attribution"
/** A visit within this long of the last tagged one keeps its channel, source and campaign. */
export const ATTRIBUTION_TTL_MS = 60 * 60 * 1000

function readStored(now: number): Attribution {
  const raw = bestEffortSync("storage.unavailable", () => deviceStorage.getItem(STORAGE_KEY), null)
  if (!raw) return NO_ATTRIBUTION
  try {
    const { channel, source, campaign, at } = JSON.parse(raw) as Attribution & { at: number }
    if (!(now - at < ATTRIBUTION_TTL_MS)) return NO_ATTRIBUTION
    if (!CHANNELS.includes(channel) || !TRAFFIC_SOURCES.includes(source)) return NO_ATTRIBUTION
    return { channel, source, campaign: CAMPAIGNS.includes(campaign) ? campaign : "none" }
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
   * `url` with the landing's source as its utm_source and a website landing's `via=site`, each
   * unless it has one, and the landing's campaign as its utm_campaign unless it names a source of
   * its own. An app's browser keeps its storage and referrer to itself, so the phone's browser sees
   * only what the link carries.
   */
  withSource(url: string): string
  /**
   * Puts the landing's source and campaign in the address bar, which an app's own Open in browser
   * menu opens.
   */
  stamp(): void
  /** A payment link turned out to pay for the account. */
  markTicket(now: number): void
}

/**
 * Runs once before routing, which can drop the landing URL's query on a redirect. Each field this
 * visit leaves untagged keeps the value from a visit in the last hour, so a reload or a second tab
 * stays attributed.
 */
export function captureLanding(now: number): Landing {
  const current = attribution(window.location.href, document.referrer, currentIsXInAppBrowser())
  const stored = readStored(now)
  let landing: Attribution = {
    channel: current.channel !== "none" ? current.channel : stored.channel,
    source: current.source !== "direct" ? current.source : stored.source,
    campaign: current.campaign !== "none" ? current.campaign : stored.campaign,
  }
  // Only a tagged visit restarts the hour; untagged visits read it without extending it.
  if (current.channel !== "none" || current.source !== "direct" || current.campaign !== "none")
    store(landing, now)
  const withSource = (url: string): string => {
    const site = landing.channel === "site"
    if (landing.source === "direct" && landing.campaign === "none" && !site) return url
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return url
    }
    const params = parsed.searchParams
    const ownSource = params.has("utm_source")
    if (landing.source !== "direct" && !ownSource) params.set("utm_source", landing.source)
    if (landing.campaign !== "none" && !ownSource && !params.has("utm_campaign"))
      params.set("utm_campaign", landing.campaign)
    if (site && !params.has("via")) params.set("via", "site")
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
      landing = { ...landing, channel: "ticket" }
      store(landing, at)
    },
  }
}
