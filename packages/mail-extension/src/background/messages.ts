import type { JournalEntry } from "./journal"
/** The vocabulary the popup and the service worker share. Both sides import this file. */

import type { SessionFailure } from "../gmail/session"

export type ScanPhase = "listing" | "fetching" | "done" | "cancelled" | "error"

export interface ScanProgress {
  jobId: string
  phase: ScanPhase
  discovered: number
  processed: number
  failed: number
  remaining: number
  startedAt: number
  updatedAt: number
  error?: string
}

/** What one scanned message yielded. Small and JSON-safe; raw bytes never reach here. */
export interface ScanRecord {
  id: string
  threadId: string
  sizeBytes: number
  outputs: { processor: string; value: unknown }[]
  error?: string
}

/**
 * One message, as the in-thread card needs it. Deliberately small: no bodies, no signatures, no
 * proof material. Everything here is derived from the bytes `bh=` covers.
 */
export interface MessageVerdict {
  id: string
  /** A DKIM signature verified over these bytes. */
  signed: boolean
  /** ...and its `d=` is organizationally aligned with From. Only then is it the supplier's word. */
  aligned: boolean
  signingDomain: string | null
  payeeDomain: string | null
  reason: string
  amount: { value: string; currency: string; source: "text" | "pdf" } | null
  reference: string | null
  /** The account printed on the invoice, electronic format. Null when it named none. */
  iban: string | null
  /** What a UK invoice prints instead of an IBAN, and what Faster Payments takes. */
  ukAccount: { accountNumber: string; sortCode: string } | null
  /** The account holder. A provider verifies the real owner against this, so a wrong one refuses. */
  accountName: string | null
  payoutSource: "text" | "pdf" | null
  /** The signature verified, but its own `x=` window had closed by this date. */
  expiredAt: string | null
  /**
   * `DkimSummaryOutcome`. Carried whole because the reasons differ in kind, not degree: a rotated
   * selector is age, an unmatched hash is tampering, and a reader must never read one as the other.
   */
  outcome: string
  /** The gateway repair that reproduced the signed body, or null when none was needed or matched. */
  repair: string | null
  /**
   * Only on a body-hash failure, and only enough to recognise a gateway by its footer.
   *
   * A gateway this extension does not know is otherwise a dead end: the message reads as altered
   * and there is nothing to act on. The tail is where an appended footer lands. It is rendered in
   * the reader's own browser, on their own mail, behind a toggle, and goes nowhere.
   */
  /**
   * The whole delivered message, on a verification failure, for reading in the card.
   *
   * Headers as well as body: header canonicalisation and the `h=` list are half of what can go
   * wrong, and a body tail cannot show either. Held only for the life of the card, written to no
   * storage and sent to no server — this is the reader's own mail, in their own browser.
   */
  raw: { bytes: number; crlf: boolean; text: string; truncated: boolean } | null
  /**
   * An inbound gateway re-serialised the message, so the signed octets no longer exist.
   *
   * Not the same failure as tampering, and reported separately: no repair can help, and telling a
   * reader their invoice was altered when their own mail gateway rewrote it sends them after the
   * wrong problem.
   */
  rebuilt: boolean
  /**
   * Every step and what it found, for reading in the card.
   *
   * A verification failure has one outcome and a dozen possible causes, and the difference between
   * them is not visible from the outcome. Printing the trace is what stops a diagnosis being a
   * conversation.
   */
  log: string[]
  /** What the invoice parse saw. Empty until the signature verifies, which gates the read. */
  parse: string[]
}

/** Whether an open Gmail tab can currently hand over delivered bytes. */
export interface SessionStatus {
  ready: boolean
  /** Named, so "no Gmail tab open" is never shown as "the endpoint changed". */
  failure?: SessionFailure
  detail?: string
  messages: number
}

export type UiRequest =
  | { type: "SESSION_STATUS" }
  /** Verify the one message the reader has open. The extension's main path. */
  | { type: "VERIFY_MESSAGE"; id: string }
  /** Start paying the invoice in that message. */
  | { type: "PAY_INVOICE"; id: string }
  /** Prove that message's signed body through the recursion tree, here in the browser. */
  | { type: "PROVE_INVOICE"; id: string }
  | { type: "SCAN_START" }
  | { type: "SCAN_STATUS" }
  | { type: "SCAN_CANCEL" }
  | { type: "SCAN_RESULTS" }
  /** What was read from each message this session. In memory only. */
  | { type: "SESSION_LOG" }
  | { type: "SESSION_LOG_CLEAR" }

export interface UiResponses {
  SESSION_STATUS: SessionStatus
  VERIFY_MESSAGE: MessageVerdict
  PAY_INVOICE: { opened: boolean }
  PROVE_INVOICE: InvoiceProof
  SCAN_START: ScanProgress
  SCAN_STATUS: ScanProgress | null
  SCAN_CANCEL: ScanProgress | null
  SCAN_RESULTS: ScanRecord[]
  SESSION_LOG: JournalEntry[]
  SESSION_LOG_CLEAR: { cleared: true }
}

/**
 * What the tree settled about a body, as the payment page shows it.
 *
 * The tree's claim, not the root's. It covers the whole signed body and the figure the classifier
 * picked out of it; binding that figure to the DKIM signature and to the destination account is the
 * root's job, and the root does not prove yet.
 */
export interface InvoiceProof {
  id: string
  /** Length of the bytes `bh=` covers. */
  bytes: number
  /** SHA-256 of those bytes, as the claim carries it. */
  bodyDigest: string
  /** Figures the sweep owned across the whole body. */
  candidates: number
  /** The figure the tree carries, in the currency's minor units. */
  minorUnits: string
  proofFields: number
  totalMs: number
}

/** Sent while a tree runs. A tree is minutes of wall time, so silence reads as a dead document. */
export interface ProveProgressEvent {
  type: "PROVE_PROGRESS"
  id: string
  done: number
  total: number
  label: string
}

export type UiRequestType = UiRequest["type"]

export type UiResult<T extends UiRequestType> =
  | { ok: true; data: UiResponses[T] }
  | { ok: false; error: string }

export type BackgroundEvent =
  | { type: "SCAN_PROGRESS"; progress: ScanProgress }
  | { type: "SCAN_RECORD"; record: ScanRecord }
  | { type: "SCAN_DONE"; progress: ScanProgress }
  | { type: "SCAN_ERROR"; progress: ScanProgress | null; error: string }
  | ProveProgressEvent

/** Ask the service worker to do something. Rejects with the worker's error text. */
export async function request<T extends UiRequestType>(
  message: Extract<UiRequest, { type: T }>,
): Promise<UiResponses[T]> {
  const result = (await chrome.runtime.sendMessage(message)) as UiResult<T> | undefined
  if (!result) throw new Error("service worker did not respond")
  if (!result.ok) throw new Error(result.error)
  return result.data
}

export function onBackgroundEvent(listener: (event: BackgroundEvent) => void): () => void {
  const wrapped = (message: unknown) => {
    if (isBackgroundEvent(message)) listener(message)
  }
  chrome.runtime.onMessage.addListener(wrapped)
  return () => chrome.runtime.onMessage.removeListener(wrapped)
}

/** Broadcast. Nothing is listening when the popup is shut, which is not an error. */
export function emit(event: BackgroundEvent): void {
  void chrome.runtime.sendMessage(event).catch(() => undefined)
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const EVENT_TYPES = new Set<BackgroundEvent["type"]>([
  "SCAN_PROGRESS",
  "SCAN_RECORD",
  "SCAN_DONE",
  "SCAN_ERROR",
])

function isBackgroundEvent(message: unknown): message is BackgroundEvent {
  const type = (message as BackgroundEvent | undefined)?.type
  return typeof type === "string" && EVENT_TYPES.has(type)
}
