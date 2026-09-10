/**
 * The service worker's side of the Gmail session.
 *
 * The worker holds no credential and calls no Google API. It asks an open Gmail tab, whose content
 * script does the same-origin fetch under the user's own session. Every failure names itself: a
 * missing tab, a changed page shape and an endpoint that stopped returning messages are three
 * different problems and only one of them is the user's to fix.
 */

import { decodeBase64 } from "@obsidion/mail-core"
import type { MessageRef, TabRequest, TabResponse, TabResponses } from "./protocol"
import { GmailSessionError } from "./session"

const GMAIL_TABS = "https://mail.google.com/*"

export type { MessageRef }

/** The messages the user's open Gmail tab is showing. Identifiers only. */
export function listOpenMessages(): Promise<MessageRef[]> {
  return ask({ type: "GMAIL_MESSAGES" })
}

/** The same octets, still base64 as the tab handed them over. For a caller that only forwards them. */
export function getRawMessageBase64(id: string): Promise<string> {
  return ask({ type: "GMAIL_RAW", id })
}

/**
 * The message exactly as it arrived: RFC 822 octets, headers and body untouched.
 *
 * Bytes, not a string. A DKIM signature covers the octets of the transfer-encoded body, so decoding
 * this to text — which forces a charset guess and normalises line endings — changes what gets hashed
 * and the signature stops verifying.
 */
export async function getRawMessage(id: string): Promise<Uint8Array> {
  const base64 = await getRawMessageBase64(id)
  const bytes = decodeBase64(base64)
  if (bytes === null) {
    throw new GmailSessionError("not-a-raw-message", `message ${id} came back undecodable`)
  }
  return bytes
}

async function ask<T extends TabRequest["type"]>(
  request: Extract<TabRequest, { type: T }>,
): Promise<TabResponses[T]> {
  const tabId = await gmailTabId()
  const response = (await chrome.tabs.sendMessage(tabId, request).catch((error: unknown) => {
    throw new GmailSessionError(
      "content-script-unreachable",
      `the Gmail tab did not answer (${errorText(error)}); reload it and try again`,
    )
  })) as TabResponse<TabResponses[T]> | undefined

  if (!response) {
    throw new GmailSessionError("content-script-unreachable", "the Gmail tab answered with nothing")
  }
  if (!response.ok) throw new GmailSessionError(response.failure, response.error)
  return response.data
}

async function gmailTabId(): Promise<number> {
  const tabs = await chrome.tabs.query({ url: GMAIL_TABS })
  // Prefer the one in front: with several accounts open it is the mailbox the user is looking at.
  const tab = tabs.find((candidate) => candidate.active) ?? tabs[0]
  if (tab?.id === undefined) {
    throw new GmailSessionError("no-gmail-tab", "open Gmail in a tab, then run this again")
  }
  return tab.id
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
