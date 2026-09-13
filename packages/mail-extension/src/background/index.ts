/**
 * Service worker entry.
 *
 * Registers its listeners synchronously at top level — the worker is re-evaluated from scratch on
 * every wake-up, and a listener added later than the first tick misses the event that woke it.
 */

import { getRawMessageBase64, listOpenMessages } from "../gmail/client"
import { GmailSessionError } from "../gmail/session"
import { errorText, type RawMessageBytes, type SessionStatus, type UiRequest } from "./messages"
import { RESUME_ALARM, cancelScan, resume, scanStatus, startScan } from "./scan"
import { readRecords } from "./state"
import { signedBodyFor } from "./prove"
import { cancelProof, enqueueProof, PROVE_ALARM, provingQueue, resumeProving, serveProvingQueue } from "./proveQueue"
import { verdictFor } from "./verdict"
import { clearJournal, journal } from "./journal"
import { serveLocalHandoff } from "../pay/localHandoff"

chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  void serveLocalHandoff(message, sender).then(
    (value) => reply({ value }),
    (error) => reply({ error: errorText(error) }),
  )
  return true
})

chrome.runtime.onInstalled.addListener(() => void resume())
chrome.runtime.onStartup.addListener(() => void resume())

// A proof outlives this worker, so it is picked back up here rather than remembered.
chrome.runtime.onInstalled.addListener(() => void resumeProving())
chrome.runtime.onStartup.addListener(() => void resumeProving())
serveProvingQueue()

// The watchdog: a scan whose worker was killed mid-slice gets picked back up within a minute.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RESUME_ALARM) void resume()
  if (alarm.name === PROVE_ALARM) void resumeProving()
})

/**
 * Requests this worker answers.
 *
 * The listener has to be selective, because everything on this channel reaches it — including the
 * progress this worker itself broadcasts while a tree runs. Answering one of those with "unknown
 * request" holds a response channel open for a message nobody is waiting on.
 */
const HANDLED = new Set<string>([
  "SESSION_STATUS",
  "VERIFY_MESSAGE",
  "PAY_INVOICE",
  "SIGNED_BODY",
  "RAW_MESSAGE",
  "PROVE_START",
  "PROVE_CANCEL",
  "PROVE_QUEUE",
  "SCAN_START",
  "SCAN_STATUS",
  "SCAN_CANCEL",
  "SCAN_RESULTS",
  "SESSION_LOG",
  "SESSION_LOG_CLEAR",
])

/**
 * Any request is also a chance to pick the proving queue back up.
 *
 * Once per worker life, because the alarm that supervises a queue does not survive an extension
 * update: without this, a job left mid-proof by one would wait for a browser restart.
 */
let queueChecked = false

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!HANDLED.has((message as { type?: string })?.type ?? "")) return false
  if (!queueChecked) {
    queueChecked = true
    void resumeProving()
  }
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
    case "VERIFY_MESSAGE":
      return verdictFor(request.id)
    case "PAY_INVOICE":
      return openPayment(request.id)
    case "SIGNED_BODY":
      return signedBodyFor(request.id)
    case "RAW_MESSAGE":
      return rawMessageFor(request.id)
    case "PROVE_START":
      return enqueueProof(request.id, request.again === true)
    case "PROVE_CANCEL":
      return cancelProof(request.id)
    case "PROVE_QUEUE":
      return provingQueue()
    case "SCAN_START":
      return startScan()
    case "SCAN_STATUS":
      return scanStatus()
    case "SCAN_CANCEL":
      return cancelScan()
    case "SCAN_RESULTS":
      return readRecords()
    case "SESSION_LOG":
      return journal()
    case "SESSION_LOG_CLEAR":
      clearJournal()
      return { cleared: true }
    default:
      throw new Error(`unknown request: ${(request as { type: string }).type}`)
  }
}

/** Forwarded as the tab handed it over. Nothing here keeps it: the page files it and drops it. */
async function rawMessageFor(id: string): Promise<RawMessageBytes> {
  const base64 = await getRawMessageBase64(id)
  return { id, bytes: Math.floor((base64.replace(/=+$/, "").length * 3) / 4), base64 }
}

/** The payment surface is an extension page: a content script cannot be trusted with one, and a
 *  Gmail tab is not ours to navigate. */
async function openPayment(id: string): Promise<{ opened: boolean }> {
  const url = chrome.runtime.getURL(`pay.html#${encodeURIComponent(id)}`)
  await chrome.tabs.create({ url })
  return { opened: true }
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
