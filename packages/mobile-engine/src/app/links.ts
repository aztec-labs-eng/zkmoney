// The links that reach the page: a URL the phone opened the app with, or a scanned or pasted one
// (internal-docs/mobile/README.md, "Claiming a paylink", "Paying a request link" and "Paying a split
// link").
import {
  memoryStore,
  normalizeTag,
  parsePayLink,
  type Needs,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { diagnosticText } from "@obsidion/core/errors"
import { LINK_CLASS_REFUSAL } from "@obsidion/sdk"
import {
  openShortLinkFlow,
  type ShortLinkDeps,
} from "@obsidion/wallet-features/flows/shortLinkFlow"
import type { OpenedLink } from "../protocol"
import type { MobilePage } from "./session"

/** A link that stays in the page: what the app asked for and its fragment. */
export type LinkInPage =
  /** A paylink: its fragment is the link's secret, and whoever has it can claim the money. */
  | { kind: "paylink"; fragment: string }
  /** A request link: its fragment is the request, and `tag` the payee a `/pay/<tag>` link names. */
  | { kind: "request"; fragment: string; tag?: string }
  /** A split link: its fragment carries the seed the split is read by. */
  | { kind: "split"; fragment: string }

/** A link the page holds for the app, under the id the app knows it by. It never leaves the page. */
export type HeldLink = LinkInPage & { id: string }

export interface LinkInbox {
  /**
   * What `url` is. A paylink, a request link or a split link stays here under an id, and becomes
   * the shown one. The same link gives the same id while the page holds it.
   */
  open(url: string): OpenedLink
  /**
   * Holds a link the scan reader found and gives its id, but shows it only once the app shows its
   * sheet: a link pasted into the top bar's search is held, and nothing reads it.
   */
  hold(link: LinkInPage): string
  /** Shows the held link `id`, whose sheet the app shows. */
  show(id: string): void
  /** Drops the hold on `id`. */
  close(id: string): void
  /** The link whose sheet the app shows last, while the page holds it. */
  shown: ReadonlyStore<HeldLink | undefined>
}

/** zk.money and its subdomains: the hosts whose links the app takes. */
const ZK_MONEY = /^(?:[a-z0-9-]+\.)*zk\.money$/

/** What a URL is, with the link the page keeps. */
export function classifyLink(
  url: string,
): Exclude<OpenedLink, { kind: LinkInPage["kind"] }> | LinkInPage {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return { kind: "unknown" }
  }
  if (parsed.protocol !== "https:" || parsed.port || !ZK_MONEY.test(parsed.hostname))
    return { kind: "unknown" }
  const path = parsed.pathname.replace(/\/+$/, "")
  const fragment = parsed.hash.replace(/^#/, "")
  switch (path) {
    case "/link":
    case "/p":
      return { kind: "paylink", fragment }
    case "/request":
    case "/r":
      return { kind: "request", fragment }
    // The apex serves a split's link as `/s`, with the same fragment as the wallet's `/split`.
    case "/split":
    case "/s":
      return { kind: "split", fragment }
    case "/connect":
      return { kind: "connect" }
  }
  if (!path.startsWith("/pay/")) return { kind: "unknown" }
  const pay = parsePayLink(parsed.href)
  const tag = pay && normalizeTag(pay.tag)
  if (!pay || !tag) return { kind: "unknown" }
  return pay.fragment ? { kind: "request", fragment: pay.fragment, tag } : { kind: "pay", tag }
}

/** The page's links, held in memory for the page's life. */
export function createLinkInbox(): LinkInbox {
  const ids = new Map<string, string>()
  const links = new Map<string, HeldLink>()
  const shown = memoryStore<HeldLink | undefined>(undefined)
  const keyOf = (link: LinkInPage) =>
    JSON.stringify([link.kind, link.kind === "request" ? link.tag : undefined, link.fragment])
  const hold = (link: LinkInPage) => {
    const key = keyOf(link)
    let id = ids.get(key)
    if (!id) {
      id = crypto.randomUUID()
      ids.set(key, id)
      links.set(id, { ...link, id })
    }
    return id
  }
  const show = (id: string) => {
    const link = links.get(id)
    if (link && shown.get()?.id !== id) shown.set(link)
  }
  return {
    open(url) {
      const link = classifyLink(url)
      if (link.kind !== "paylink" && link.kind !== "request" && link.kind !== "split") return link
      const id = hold(link)
      show(id)
      return { kind: link.kind, id }
    },
    hold,
    show,
    close(id) {
      const link = links.get(id)
      if (!link) return
      links.delete(id)
      ids.delete(keyOf(link))
      if (shown.get()?.id === id) shown.set(undefined)
    },
    shown: shown.readonly,
  }
}

/** The words of a short link's lookup that ends it: a link the wallet's classes refuse. */
const refusal = (e: unknown) =>
  e instanceof Error && diagnosticText(e) === LINK_CLASS_REFUSAL ? LINK_CLASS_REFUSAL : undefined

/**
 * The full fragment a short link stands for, read with wallet-features' `openShortLinkFlow` until
 * the link's create lands, as the web's short link screens read it. Undefined once refused.
 */
export function lookUpShortLink<N extends Needs>(
  page: MobilePage,
  seed: Uint8Array,
  needs: N,
  find: ShortLinkDeps<N>["find"],
  signal: AbortSignal,
) {
  return new Promise<string | undefined>((resolve) => {
    const flow = openShortLinkFlow({ page, seed, needs, find, refusal }, () => ({ open: resolve }))
    const stop = flow.refused.subscribe(() => resolve(undefined))
    signal.addEventListener("abort", () => {
      stop()
      resolve(undefined)
    })
    flow.start(signal)
  })
}
