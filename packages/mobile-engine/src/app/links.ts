// The links that reach the page: a URL the phone opened the app with, or a scanned or pasted one
// (docs/mobile/README.md, "Claiming a paylink").
import {
  memoryStore,
  normalizeTag,
  parsePayLink,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import type { OpenedLink } from "../protocol"

/** A paylink the page holds for the app, under the id the app knows it by. */
export interface HeldLink {
  id: string
  /** The link's secret: whoever has it can claim the money. It never leaves the page. */
  fragment: string
}

export interface LinkInbox {
  /**
   * What `url` is. A paylink's fragment stays here under an id, and becomes the shown one. The
   * same link gives the same id while the page holds it.
   */
  open(url: string): OpenedLink
  /** Holds a paylink's fragment the scan reader found, as `open` does, and gives its id. */
  hold(fragment: string): string
  /** Drops the hold on `id`. */
  close(id: string): void
  /** The paylink the app opened last, while the page holds it. */
  shown: ReadonlyStore<HeldLink | undefined>
}

/** zk.money and its subdomains: the hosts whose links the app takes. */
const ZK_MONEY = /^(?:[a-z0-9-]+\.)*zk\.money$/

/** What a URL is, with a paylink's fragment, which `open` keeps. */
export function classifyLink(
  url: string,
): Exclude<OpenedLink, { kind: "paylink" }> | { kind: "paylink"; fragment: string } {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return { kind: "unknown" }
  }
  if (parsed.protocol !== "https:" || parsed.port || !ZK_MONEY.test(parsed.hostname))
    return { kind: "unknown" }
  const path = parsed.pathname.replace(/\/+$/, "")
  switch (path) {
    case "/link":
    case "/p":
      return { kind: "paylink", fragment: parsed.hash.replace(/^#/, "") }
    case "/request":
    case "/r":
      return { kind: "request" }
    case "/connect":
      return { kind: "connect" }
  }
  if (!path.startsWith("/pay/")) return { kind: "unknown" }
  const pay = parsePayLink(parsed.href)
  const tag = pay && normalizeTag(pay.tag)
  if (!pay || !tag) return { kind: "unknown" }
  return pay.fragment ? { kind: "request" } : { kind: "pay", tag }
}

/** The page's links, held in memory for the page's life. */
export function createLinkInbox(): LinkInbox {
  const ids = new Map<string, string>()
  const fragments = new Map<string, string>()
  const shown = memoryStore<HeldLink | undefined>(undefined)
  const hold = (fragment: string) => {
    let id = ids.get(fragment)
    if (!id) {
      id = crypto.randomUUID()
      ids.set(fragment, id)
      fragments.set(id, fragment)
    }
    if (shown.get()?.id !== id) shown.set({ id, fragment })
    return id
  }
  return {
    open(url) {
      const link = classifyLink(url)
      return link.kind === "paylink" ? { kind: "paylink", id: hold(link.fragment) } : link
    },
    hold,
    close(id) {
      const fragment = fragments.get(id)
      if (fragment === undefined) return
      fragments.delete(id)
      ids.delete(fragment)
      if (shown.get()?.id === id) shown.set(undefined)
    },
    shown: shown.readonly,
  }
}
