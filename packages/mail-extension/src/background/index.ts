/**
 * Service worker entry.
 *
 * Registers its listeners synchronously at top level — the worker is re-evaluated from scratch on
 * every wake-up, and a listener added later than the first tick misses the event that woke it.
 */

import { listOpenMessages } from "../gmail/client"
import { GmailSessionError } from "../gmail/session"
import { errorText, type SessionStatus, type UiRequest } from "./messages"
import { RESUME_ALARM, cancelScan, resume, scanStatus, startScan } from "./scan"
import { readRecords } from "./state"

chrome.runtime.onInstalled.addListener(() => void resume())
chrome.runtime.onStartup.addListener(() => void resume())

// The watchdog: a scan whose worker was killed mid-slice gets picked back up within a minute.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RESUME_ALARM) void resume()
})

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handle(message as UiRequest)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error: unknown) => sendResponse({ ok: false, error: errorText(error) }))
  // Keeps the response channel open for the async handler.
  return true
})

async function handle(request: UiRequest): Promise<unknown> {
  switch (request.type) {
    case "SESSION_STATUS":
      return sessionStatus()
    case "SCAN_START":
      return startScan()
    case "SCAN_STATUS":
      return scanStatus()
    case "SCAN_CANCEL":
      return cancelScan()
    case "SCAN_RESULTS":
      return readRecords()
    default:
      throw new Error(`unknown request: ${(request as { type: string }).type}`)
  }
}

/** Names what is wrong rather than reporting an empty mailbox. There is nothing to sign in to. */
async function sessionStatus(): Promise<SessionStatus> {
  try {
    return { ready: true, messages: (await listOpenMessages()).length }
  } catch (error) {
    if (error instanceof GmailSessionError) {
      return { ready: false, failure: error.failure, detail: error.message, messages: 0 }
    }
    throw error
  }
}
