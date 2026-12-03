import type { EngineReply, OpenedLink } from "@obsidion/mobile-engine/protocol"
import type { EngineClient } from "../engineClient/engineClient"
import type { Links } from "./links"

/** What the app needs of the native links module, so a test can stand in for it. */
export interface LinksNative {
  open(): Promise<string | null>
  done(): Promise<void>
  openInBrowser(): Promise<void>
  addListener(event: "onLink", listener: () => void): { remove(): void }
}

/** Where a link the phone opened the app with takes it, when not to the claim sheet. */
export type OpenedNext =
  /** Send, with the payee's @tag in its search, as a scanned pay link opens it. */
  | { kind: "send"; tag: string }
  /** A request or a connect link, which the app can't finish yet and the browser can. */
  | { kind: "missing"; feature: "request" | "connect" }

export interface OpenedLinks {
  /** Where the last link takes the app, until it took it there. */
  get(): OpenedNext | undefined
  subscribe(listener: () => void): () => void
  /** The app took the link, or the person closed what it opened: the phone forgets the link. */
  done(): void
  /** Opens the link in the phone's browser, and the phone forgets it. */
  openInBrowser(): void
  /**
   * Holds links, as the demo does while it runs and the pay sheet while it follows a payment: a link
   * waits on the phone until every hold is released, then opens. Returns the release.
   */
  hold(): () => void
}

/**
 * Follows the links the phone opens the app with (docs/mobile/README.md, "Links"). The native
 * module holds each link and hands it to the page, and this file hears only the page's reply: a
 * paylink's id, which opens the claim sheet through `links`, a payee's @tag, or a kind. It asks
 * when a link arrives and whenever the page has loaded, so a link that cold-started the app waits
 * for the page, and a page that iOS or Android reloaded gets the open link again.
 */
export function followOpenedLinks(
  engine: Pick<EngineClient, "getState" | "subscribe">,
  links: Pick<Links, "claim" | "get" | "close">,
  native: LinksNative,
): OpenedLinks {
  let next: OpenedNext | undefined
  const listeners = new Set<() => void>()
  const show = (value: OpenedNext | undefined) => {
    if (value === next) return
    next = value
    for (const listener of listeners) listener()
  }
  /** Each reply's turn: only the last link's sheet may forget the link the phone holds. */
  let turn = 0
  const route = (link: OpenedLink) => {
    const mine = ++turn
    const last = () => mine === turn
    // The phone holds only the newest link, so it replaces the claim sheet, as a newer paylink does.
    // A claim Wallet carries runs on, since dropping its link would stop it.
    const shown = links.get()
    if (shown && !shown.carried && link.kind !== "paylink") links.close(shown.id)
    switch (link.kind) {
      case "paylink":
        show(undefined)
        links.claim({
          id: link.id,
          openInBrowser: () => {
            if (!last()) return
            // The phone forgets the link the browser takes, so its claim sheet goes with it.
            void native.openInBrowser().finally(() => links.close(link.id))
          },
          onClose: () => {
            if (last()) void native.done()
          },
        })
        return
      case "pay":
        show({ kind: "send", tag: link.tag })
        return
      case "request":
      case "connect":
        show({ kind: "missing", feature: link.kind })
        return
      case "unknown":
        show(undefined)
        void native.openInBrowser()
        return
    }
  }

  let holds = 0
  let opening = false
  let again = false
  const open = async () => {
    // The page's next load asks again.
    if (holds > 0 || !engine.getState()) return
    if (opening) {
      again = true
      return
    }
    opening = true
    let reply: EngineReply<"openLink"> | undefined
    try {
      const json = await native.open()
      reply = json === null ? undefined : JSON.parse(json)
    } catch {
      // The page could not answer, and the phone holds the link for its next load.
    } finally {
      opening = false
    }
    // A link the demo started over waits on the phone, which hands it over again once released.
    if (reply?.ok && holds === 0) route(reply.value)
    if (again) {
      again = false
      void open()
    }
  }

  let loaded = !!engine.getState()
  engine.subscribe(() => {
    const now = !!engine.getState()
    if (now && !loaded) void open()
    loaded = now
  })
  native.addListener("onLink", () => void open())
  void open()

  return {
    get: () => next,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    done() {
      show(undefined)
      void native.done()
    },
    openInBrowser() {
      show(undefined)
      void native.openInBrowser()
    },
    hold() {
      holds++
      // The phone keeps the link, which opens again once released.
      show(undefined)
      let released = false
      return () => {
        if (released) return
        released = true
        holds--
        if (holds === 0) void open()
      }
    },
  }
}
