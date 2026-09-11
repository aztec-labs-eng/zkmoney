import type { JournalEntry } from "./journal"
/** The vocabulary the popup and the service worker share. Both sides import this file. */

import type { SessionFailure } from "../gmail/session"
import type { InvoiceConfidence, InvoiceMethod } from "../invoice/types"
import type { Provability } from "../prove/provability"
import type { ProofJob } from "../prove/queue/store"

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
  /**
   * `bh=` from the signature that verified, base64 as the sender wrote it.
   *
   * The pay page holds the leaves' finished digest against this. Without it the page would show a
   * digest nobody checks, and the proof's binding to the SIGNED bytes would be procedural — the
   * worker handed the prover those bytes — rather than something a reader can see.
   */
  bodyHash: string | null
  amount: { value: string; currency: string; source: "text" | "pdf" } | null
  /**
   * What the reader made of the document, before any circuit runs.
   *
   * A structured e-invoice and a text guess are not the same claim, and a page that renders them
   * identically tells a payer nothing about how far to trust the figure in front of them.
   */
  extraction: {
    method: InvoiceMethod
    confidence: InvoiceConfidence
    issuer: string | null
    dueDate: string | null
    issueDate: string | null
    /** The file the winning evidence came out of, carrier PDF before embedded XML. */
    filename: string | null
    warnings: string[]
  } | null
  /** Every distinct figure found where the total was picked, largest first. */
  figures: { value: string; currency: string; picked: boolean }[]
  reference: string | null
  /** The account printed on the invoice, electronic format. Null when it named none. */
  iban: string | null
  /** What a UK invoice prints instead of an IBAN, and what Faster Payments takes. */
  ukAccount: { accountNumber: string; sortCode: string } | null
  /** The account holder. A provider verifies the real owner against this, so a wrong one refuses. */
  accountName: string | null
  /** The bank the block names, and the account's BIC, where printed. */
  bankName: string | null
  bic: string | null
  payoutSource: "text" | "pdf" | null
  /** Who the document names as the payee. Not the signer: that is `payeeDomain`, and it binds. */
  payee: {
    name: string
    at: "bank" | "letterhead"
    kind: "business" | "individual"
    source: "text" | "pdf"
    /** Under the letterhead, when it reads as one: what a payout provider files the account under. */
    address?: {
      streetLine1: string
      streetLine2?: string
      city: string
      state?: string
      postalCode?: string
      country?: string
    }
  } | null
  /** The signature verified, but its own `x=` window had closed by this date. */
  expiredAt: string | null
  /** Whether the proofs the pay page needs can close, decided at read and before any proving. */
  provability: Provability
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
  /** The bytes that message's signature covers, for the page that proves them. */
  | { type: "SIGNED_BODY"; id: string }
  /** The whole message as delivered, for filing with the service. */
  | { type: "RAW_MESSAGE"; id: string }
  /** Queue a proof of that message. It runs in the offscreen document, not in the asking page. */
  | { type: "PROVE_START"; id: string; again?: boolean }
  /** Drop a proof that has not started. */
  | { type: "PROVE_CANCEL"; id: string }
  /** Every job, in the order they were asked for. */
  | { type: "PROVE_QUEUE" }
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
  SIGNED_BODY: SignedBody
  RAW_MESSAGE: RawMessageBytes
  PROVE_START: ProofJob
  PROVE_CANCEL: ProofJob | null
  PROVE_QUEUE: ProofJob[]
  SCAN_START: ScanProgress
  SCAN_STATUS: ScanProgress | null
  SCAN_CANCEL: ScanProgress | null
  SCAN_RESULTS: ScanRecord[]
  SESSION_LOG: JournalEntry[]
  SESSION_LOG_CLEAR: { cleared: true }
}

/** The RFC 822 bytes as Gmail delivered them, base64. Handed on, never kept. */
export interface RawMessageBytes {
  id: string
  bytes: number
  base64: string
}

/** The bytes `bh=` covers, base64 because extension messaging carries JSON and not bytes. */
export interface SignedBody {
  id: string
  bytes: number
  base64: string
  /** The header block as delivered: the part boundaries an attachment sits between are named there. */
  headers: string
  /** `bh=` from the signature that verified, base64 as the sender wrote it. */
  bodyHash: string | null
}

export type UiRequestType = UiRequest["type"]

export type UiResult<T extends UiRequestType> =
  | { ok: true; data: UiResponses[T] }
  | { ok: false; error: string }

export type BackgroundEvent =
  | { type: "PROVE_DONE"; id: string }
  | { type: "SCAN_PROGRESS"; progress: ScanProgress }
  | { type: "SCAN_RECORD"; record: ScanRecord }
  | { type: "SCAN_DONE"; progress: ScanProgress }
  | { type: "SCAN_ERROR"; progress: ScanProgress | null; error: string }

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
  "PROVE_DONE",
  "SCAN_PROGRESS",
  "SCAN_RECORD",
  "SCAN_DONE",
  "SCAN_ERROR",
])

function isBackgroundEvent(message: unknown): message is BackgroundEvent {
  const type = (message as BackgroundEvent | undefined)?.type
  return typeof type === "string" && EVENT_TYPES.has(type)
}
