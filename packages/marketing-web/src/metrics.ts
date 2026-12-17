import { tierApex } from "./tier"
import { xBrowser } from "./xBrowser"

const CAMPAIGNS = ["waitlist", "mobile-app", "card", "beta", "investments"]

/** The closed campaign bucket for analytics, never the raw UTM. */
export function campaignOf(href: string): string | undefined {
  const value = new URL(href).searchParams.get("utm_campaign")?.trim().toLowerCase()
  if (!value) return undefined
  return CAMPAIGNS.includes(value) ? value : "other"
}

// Identifier-free page pings: no id, cookie or storage, only closed values. They ride the wallet
// CDN's /svc/usage proxy, which adds the ingest key; zkmoney-api forwards them to PostHog.

const PROD_HOST = /^(www\.)?zk\.money$/
const WALLET_HOST = /^wallet(\.staging)?\.zk\.money$/

/** The wallet's TrafficSource values (web-wallet lib/trafficSource.ts), the API's `source` enum. */
const TAGGED = ["email", "x-post", "x-ads", "search", "telegram", "discord", "reddit", "wallet", "other"]
const REFERRER_SOURCES: [string, RegExp][] = [
  ["x-post", /^((www|mobile)\.)?(x|twitter)\.com$|^t\.co$/],
  ["search", /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com|yahoo\.com)$/],
  ["telegram", /(^|\.)(t\.me|telegram\.org|telegram\.me)$/],
  ["discord", /(^|\.)(discord\.com|discordapp\.com|discord\.gg)$/],
  ["reddit", /(^|\.)reddit\.com$/],
]
const OWN_HOST = /(^|\.)zk\.money$|^localhost$/

/** Closed referrer sites for the landing ping, in the order a hostname is matched. */
const REFERRER_SITES: [string, string[]][] = [
  ["google", ["google.com"]],
  ["bing", ["bing.com"]],
  ["duckduckgo", ["duckduckgo.com"]],
  ["brave", ["search.brave.com"]],
  ["yahoo", ["yahoo.com"]],
  ["x", ["x.com", "twitter.com", "t.co"]],
  ["reddit", ["reddit.com"]],
  ["telegram", ["t.me", "telegram.org"]],
  ["discord", ["discord.com", "discord.gg", "discordapp.com"]],
  ["youtube", ["youtube.com", "youtu.be"]],
  ["linkedin", ["linkedin.com", "lnkd.in"]],
  ["facebook", ["facebook.com", "fb.com"]],
  ["instagram", ["instagram.com"]],
  ["github", ["github.com"]],
  ["hacker-news", ["news.ycombinator.com"]],
  ["farcaster", ["warpcast.com", "farcaster.xyz"]],
  ["aztec", ["aztec.network"]],
]

/** A closed referrer site, never a raw hostname. Our own hosts and an empty referrer send none. */
export function referrerSite(referrer: string): string | undefined {
  const host = hostOf(referrer)?.toLowerCase()
  if (!host || OWN_HOST.test(host)) return undefined
  const isSite = (domain: string) => host === domain || host.endsWith(`.${domain}`)
  if (isSite("google.com") || /^([a-z0-9-]+\.)*google\.[a-z.]+$/.test(host)) return "google"
  return REFERRER_SITES.find(([, domains]) => domains.some(isSite))?.[0] ?? "other"
}

export function ingestUrl(hostname: string): string {
  const wallet = PROD_HOST.test(hostname)
    ? "https://wallet.zk.money"
    : "https://wallet.staging.zk.money"
  return `${wallet}/svc/usage/events`
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

/** A known utm_source, else the referrer's site; an unknown utm_source still counts as `other`. */
export function trafficSource(href: string, referrer: string): string {
  const utm = new URL(href).searchParams.get("utm_source")
  if (utm && utm !== "direct") return TAGGED.includes(utm) ? utm : "other"
  const host = hostOf(referrer)
  if (!host || OWN_HOST.test(host)) return "direct"
  return REFERRER_SOURCES.find(([, pattern]) => pattern.test(host))?.[0] ?? "other"
}

/**
 * The wallet attributes a visit from its own URL, and this page is its referrer, so wallet links
 * carry the visit's utm tags, or without one the referrer's host as `ref`.
 * `via=site` gives the wallet its `site` channel: the visit came through this page.
 */
export function walletHref(href: string, pageHref: string, referrer: string): string {
  const url = new URL(href)
  const params = new URL(pageHref).searchParams
  params.forEach((value, key) => {
    if (key.startsWith("utm_")) url.searchParams.set(key, value)
  })
  const utm = params.get("utm_source")
  const host = hostOf(referrer)
  if ((!utm || utm === "direct") && host && !OWN_HOST.test(host)) url.searchParams.set("ref", host)
  url.searchParams.set("via", "site")
  return url.toString()
}

export function ping(event: string, props?: Record<string, string | boolean>) {
  try {
    // text/plain keeps the request CORS-simple; keepalive outlives a click that leaves the page.
    fetch(ingestUrl(location.hostname), {
      method: "POST",
      keepalive: true,
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ event, platform: "marketing-web", app_version: "1", props }),
    }).catch(() => {})
  } catch {
    // A ping never breaks the page.
  }
}

export function mountMetrics(doc: Document, page?: string) {
  const inApp = xBrowser(navigator.userAgent)
  const campaign = campaignOf(location.href)
  const referrer = referrerSite(doc.referrer)
  ping("marketing_landing_view", {
    ...(page && { page }),
    source: trafficSource(location.href, doc.referrer),
    ...(campaign && { campaign }),
    ...(referrer && { referrer }),
    ...(inApp && { in_app: inApp }),
  })
  // One build serves every tier and its HTML names prod, so wallet and docs links move to the
  // page's own tier.
  const apex = tierApex(location.hostname)
  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
    const sub = /^(wallet|docs)\.zk\.money$/.exec(a.hostname)?.[1]
    if (sub) a.hostname = `${sub}.${apex}`
    if (WALLET_HOST.test(a.hostname)) a.href = walletHref(a.href, location.href, doc.referrer)
  })
  doc.addEventListener("click", (e) => {
    const link = (e.target as Element | null)?.closest<HTMLElement>("[data-cta]")
    const cta = link?.dataset.cta
    if (cta) ping("marketing_cta_clicked", { cta, ...(page && { page }) })
  })
  if (typeof IntersectionObserver === "undefined") return
  // Once per section per page load, when half of it is on screen or it fills half the screen.
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const screen = entry.rootBounds?.height ?? window.innerHeight
        if (entry.intersectionRatio < 0.5 && entry.intersectionRect.height < screen / 2) continue
        const el = entry.target as HTMLElement
        seen.unobserve(el)
        ping("marketing_section_viewed", { section: el.dataset.section! })
      }
    },
    { threshold: Array.from({ length: 11 }, (_, i) => i / 10) },
  )
  doc.querySelectorAll<HTMLElement>("[data-section]").forEach((el) => seen.observe(el))
}
