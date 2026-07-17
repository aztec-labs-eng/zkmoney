import type { Cta, FeatureEntry, ModeContent, SiteMode } from "./types"

export const SITE_URL = "https://discover.zk.money"
export const SITE_NAME = "Discover zk.money"
export const SITE_DESCRIPTION =
  "A scroll-driven journey through zk.money: private, self-custodied, person-to-person payments on Aztec — money you can move without putting it on display."

export const SOCIAL_X_URL = "https://twitter.com/obsidionlabs"

/** Default reflects the repo's verified launch state: private beta on Aztec testnet.
 * Override at build time with VITE_SITE_MODE, or per-URL with ?mode= (for previews/tests). */
export const DEFAULT_MODE: SiteMode = "prelaunch"

const HOW_IT_WORKS: Cta = { label: "See how it works", href: "#proof-without-display" }

/** invite/live CTA links intentionally point at the X account until real
 * distribution links exist — see claims.ts (needs-human-review) before flipping modes. */
export const MODE_CONTENT: Record<SiteMode, ModeContent> = {
  prelaunch: {
    availability:
      "zk.money is in private beta on Aztec testnet. Everything above is the product as it exists today — not a promise.",
    primary: { label: "Follow for early access", href: SOCIAL_X_URL, external: true },
    secondary: HOW_IT_WORKS,
    showCampaignMotif: false,
  },
  invite: {
    availability: "zk.money is rolling out in waves. If you have an invite, you're one of the first.",
    primary: { label: "Get your invite", href: SOCIAL_X_URL, external: true },
    secondary: HOW_IT_WORKS,
    showCampaignMotif: false,
  },
  live: {
    availability: "zk.money is live.",
    primary: { label: "Get the app", href: SOCIAL_X_URL, external: true },
    secondary: HOW_IT_WORKS,
    showCampaignMotif: false,
  },
}

export function resolveSiteMode(envMode: string | undefined, search: string): SiteMode {
  const fromUrl = new URLSearchParams(search).get("mode")
  const candidate = fromUrl ?? envMode ?? DEFAULT_MODE
  return candidate === "invite" || candidate === "live" ? candidate : "prelaunch"
}

/** Verified feature index for the finale. Each entry anchors back into the journey. */
export const FEATURES: FeatureEntry[] = [
  {
    id: "private-transfers",
    title: "Private transfers",
    body: "Send to any @tag. Amounts and counterparties stay between the two of you.",
    status: "live",
    chapterId: "send-to-a-person",
  },
  {
    id: "tags",
    title: "Human-readable tags",
    body: "yourname.zk.money — claimed in the app, free, registered onchain.",
    status: "live",
    chapterId: "send-to-a-person",
  },
  {
    id: "passkeys",
    title: "Passkey accounts",
    body: "Create your account with Face ID. Self-custody with no seed phrase to write down.",
    status: "live",
    chapterId: "yours-means-yours",
  },
  {
    id: "proving",
    title: "On-device proving",
    body: "A full private execution environment runs on your phone. Keys and private state never leave it.",
    status: "live",
    chapterId: "proof-without-display",
  },
  {
    id: "paylinks",
    title: "Payment links",
    body: "Fold a payment into a shareable link. Optional email protection; reclaim if it expires unclaimed.",
    status: "live",
    chapterId: "money-by-link",
  },
  {
    id: "requests",
    title: "Payment requests",
    body: "Ask to be paid — by contact or by link — and get settled privately in-app.",
    status: "live",
    chapterId: "money-by-link",
  },
  {
    id: "deposits",
    title: "Deposits from Ethereum",
    body: "A fresh one-time address per deposit, from any Ethereum wallet. Unlinkable to your @tag.",
    status: "live",
    chapterId: "from-ethereum",
  },
  {
    id: "withdrawals",
    title: "Withdrawals to Ethereum",
    body: "Send from zk.money to any Ethereum address. Finalization is permissionless.",
    status: "live",
    chapterId: "from-ethereum",
  },
  {
    id: "sponsored-fees",
    title: "Sponsored network fees",
    body: "Sends are free in the app today — network fees are sponsored, no gas to manage.",
    status: "live",
    chapterId: "feels-normal",
  },
  {
    id: "cancel",
    title: "Cancel in-flight payments",
    body: "Changed your mind? A pending payment can be cancelled before it lands.",
    status: "live",
    chapterId: "feels-normal",
  },
]
