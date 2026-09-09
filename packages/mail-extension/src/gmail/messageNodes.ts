/**
 * Finding the messages Gmail is showing, in either view it shows them in.
 *
 * The two views name messages differently and neither is documented, so this is the one file that
 * knows Gmail's private structure. Everything else takes a `MessageSite` and never touches the DOM.
 *
 * **Conversation view** puts `data-message-id="#msg-f:<decimal>"` on each message, expanded or not —
 * a thread keeps every message in the DOM, so an id alone means "in this thread", not "on screen".
 * A laid-out `.a3s` body is what separates the open message from its collapsed siblings.
 *
 * **List view** carries no `data-message-id` at all. Rows are threads, identified by
 * `data-legacy-last-non-draft-message-id` in HEX, which converts to the decimal the raw endpoint
 * wants. Verified against three live rows: `1a05ebc8fa4a04dd` is `1875164068294821085`, and the
 * sibling `data-thread-id` reads `#thread-f:1875164068294821085`.
 */

/** A place a card can be attached, and the message it is about. */
export interface MessageSite {
  /** `msg-f:<decimal>`, what `permmsgid` takes. */
  id: string
  /** The element to hang a card off. */
  host: HTMLElement
  view: "conversation" | "list"
}

/** Gmail's message body. Private structure, so the layout check below carries the real weight. */
const BODY = ".a3s"

/** A list row's own last non-draft message. Drafts are not invoices. */
const ROW_MESSAGE = "data-legacy-last-non-draft-message-id"

export function messageSites(root: ParentNode = document): MessageSite[] {
  const sites = [...conversationSites(root), ...listSites(root)]
  const seen = new Set<string>()
  return sites.filter((site) => !seen.has(site.id) && seen.add(site.id))
}

function conversationSites(root: ParentNode): MessageSite[] {
  const sites: MessageSite[] = []
  for (const host of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const id = host.getAttribute("data-message-id")?.replace(/^#/, "")
    if (id && isExpanded(host)) sites.push({ id, host, view: "conversation" })
  }
  return sites
}

function listSites(root: ParentNode): MessageSite[] {
  const sites: MessageSite[] = []
  for (const node of root.querySelectorAll<HTMLElement>(`[${ROW_MESSAGE}]`)) {
    const id = messageIdFromHex(node.getAttribute(ROW_MESSAGE))
    const host = node.closest<HTMLElement>("tr")
    // A row repeats its ids in a hidden summary span; the <tr> is what dedupes them.
    if (id && host) sites.push({ id, host, view: "list" })
  }
  return sites
}

/**
 * A laid-out body of its own. A collapsed message keeps its node and its id but renders no body, so
 * a class rename surfaces as "no open message" rather than as the whole thread at once.
 */
export function isExpanded(node: HTMLElement): boolean {
  const body = node.querySelector<HTMLElement>(BODY)
  return !!body && body.getClientRects().length > 0
}

/** Hex to the decimal `msg-f:` form. Null for anything that is not a hex id. */
export function messageIdFromHex(hex: string | null): string | null {
  if (!hex || !/^[0-9a-f]{8,20}$/i.test(hex)) return null
  return `msg-f:${BigInt(`0x${hex}`).toString(10)}`
}

/** Where a card goes: above the body in a thread, into the row's hover toolbar in a list. */
export function anchorFor(site: MessageSite): { parent: HTMLElement; before: Node | null } | null {
  if (site.view === "conversation") {
    const body = site.host.querySelector<HTMLElement>(BODY)
    return body?.parentElement ? { parent: body.parentElement, before: body } : null
  }
  const toolbar = site.host.querySelector<HTMLElement>("ul[role=toolbar]")
  return toolbar ? { parent: toolbar, before: toolbar.firstChild } : null
}
