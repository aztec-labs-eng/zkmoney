/**
 * Content script in the extension's own world, on `https://mail.google.com/*`.
 *
 * It exists because a same-origin `fetch` from inside the page carries the user's Gmail session
 * cookies without the extension holding a credential of any kind. The service worker asks; this
 * fetches; the delivered bytes come back base64, because extension messaging is JSON.
 */

import type { MessageRef, TabRequest, TabResponse } from "./protocol"
import {
  GmailSessionError,
  INBOX_KEY_ATTRIBUTE,
  accountIndex,
  downloadLinks,
  looksLikeRfc822,
  unwrapShowOriginal,
  rawMessageUrl,
  type SessionFailure,
} from "./session"

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const request = message as TabRequest
  if (request?.type !== "GMAIL_MESSAGES" && request?.type !== "GMAIL_RAW") return undefined
  handle(request)
    .then((data) => sendResponse({ ok: true, data } satisfies TabResponse<unknown>))
    .catch((error: unknown) => sendResponse(failureOf(error)))
  // Keeps the response channel open for the async handler.
  return true
})

async function handle(request: TabRequest): Promise<unknown> {
  return request.type === "GMAIL_MESSAGES" ? openMessages() : rawMessage(request.id)
}

/**
 * The message the reader currently has open, as an identifier.
 *
 * Only expanded messages count. A Gmail thread keeps every message in the DOM whether or not it is
 * open, so matching `[data-message-id]` alone returns the whole conversation and turns reading one
 * invoice into a scan of ten. This extension acts on what is on screen and nothing else.
 *
 * Read from the DOM on purpose: an id is not signed content. The bytes it names still come from the
 * raw endpoint and nowhere else.
 */
function openMessages(): MessageRef[] {
  const refs = new Map<string, MessageRef>()
  for (const node of document.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const id = node.getAttribute("data-message-id")?.replace(/^#/, "")
    if (!id || !isExpanded(node)) continue
    const thread = node.closest<HTMLElement>("[data-thread-perm-id]")
    refs.set(id, {
      id,
      threadId: thread?.getAttribute("data-thread-perm-id")?.replace(/^#/, "") ?? "",
    })
  }
  return [...refs.values()]
}

/**
 * A laid-out body of its own. `.a3s` is Gmail's message body, private structure like the rest of
 * this file, so the layout check carries the weight: a body that is present but not rendered is a
 * collapsed message, and a class rename shows up as "no open message" rather than as ten of them.
 */
export function isExpanded(node: HTMLElement): boolean {
  const body = node.querySelector<HTMLElement>(".a3s")
  return !!body && body.getClientRects().length > 0
}

async function rawMessage(id: string): Promise<string> {
  const account = accountIndex(location.pathname)
  if (account === null) {
    throw new GmailSessionError(
      "unexpected-account-path",
      `open Gmail on a mailbox: "${location.pathname}" is not /mail/u/<n>/`,
    )
  }

  const inboxKey = document.documentElement.getAttribute(INBOX_KEY_ATTRIBUTE)
  if (!inboxKey) {
    throw new GmailSessionError(
      "no-inbox-key",
      "Gmail's page state no longer publishes an inbox key where this extension looks for it",
    )
  }

  const url = rawMessageUrl({ accountIndex: account, inboxKey, permMessageId: id })
  const response = await fetch(url, { credentials: "include", redirect: "follow" })
  if (!response.ok) {
    throw new GmailSessionError("http-error", `Gmail answered ${response.status} for ${id}`)
  }

  const bytes = new Uint8Array(await response.arrayBuffer())
  if (looksLikeRfc822(bytes)) return toBase64(bytes)

  // `view=om` renders a viewer rather than serving the bytes. Prefer the file the page links to
  // over the copy it renders: the rendered one has been through HTML escaping, and DKIM is defined
  // over exact octets.
  const html = new TextDecoder("latin1").decode(bytes)
  for (const href of downloadLinks(html, url)) {
    const file = await fetch(new URL(href, location.origin).toString(), {
      credentials: "include",
      redirect: "follow",
    }).catch(() => null)
    if (!file?.ok) continue
    const raw = new Uint8Array(await file.arrayBuffer())
    if (looksLikeRfc822(raw)) return toBase64(raw)
  }

  // Failing that, the copy inside the page. Safe because it cannot fabricate a passing message:
  // the signed body hash is the referee, so a mis-decoded byte fails `bh=` rather than verifying.
  const unwrapped = unwrapShowOriginal(bytes)
  if (unwrapped) return toBase64(unwrapped)

  // Never fall back to the RENDERED message. Sanitised bytes verify against nothing.
  throw new GmailSessionError(
    "not-a-raw-message",
    `the raw endpoint answered with ${bytes.length} bytes that are neither an RFC 5322 message` +
      " nor a Show Original page — the session may have expired, or view=om has changed",
  )
}

function failureOf(error: unknown): TabResponse<never> {
  const failure: SessionFailure =
    error instanceof GmailSessionError ? error.failure : "content-script-unreachable"
  return { ok: false, failure, error: error instanceof Error ? error.message : String(error) }
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}
