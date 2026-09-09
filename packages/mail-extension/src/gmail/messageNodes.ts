/**
 * Finding the message the reader has open.
 *
 * The conversation view is the only surface this acts on. A list row shows a subject and a sender,
 * which is not enough to decide anything about a payment, and putting a Pay button next to fifty of
 * them invites paying the wrong one. So the card appears where the invoice is actually being read.
 *
 * Gmail names each message with `data-message-id="#msg-f:<decimal>"`, but a thread keeps every
 * message in the DOM whether or not it is open — matching that attribute alone turns reading one
 * invoice into fetching ten. A laid-out body is what separates the open message from its collapsed
 * siblings.
 *
 * The id is read from the DOM on purpose: an id is not signed content. The bytes it names still come
 * from the raw endpoint and nowhere else.
 */

/** A place a card can be attached, and the message it is about. */
export interface MessageSite {
  /** `msg-f:<decimal>`, what `permmsgid` takes. */
  id: string
  /** The message container to hang a card inside. */
  host: HTMLElement
}

/** Gmail's message body. Private structure, so the layout check below carries the real weight. */
const BODY = ".a3s"

export function messageSites(root: ParentNode = document): MessageSite[] {
  const sites: MessageSite[] = []
  for (const host of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const id = host.getAttribute("data-message-id")?.replace(/^#/, "")
    if (id && isExpanded(host)) sites.push({ id, host })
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

/** Above the body, so the verdict is read before the content it is a verdict about. */
export function anchorFor(site: MessageSite): { parent: HTMLElement; before: Node | null } | null {
  const body = site.host.querySelector<HTMLElement>(BODY)
  return body?.parentElement ? { parent: body.parentElement, before: body } : null
}
