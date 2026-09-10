/**
 * What the extension read from each message this session, for reading and downloading in the popup.
 *
 * In memory only, and never the message itself. A service worker's memory dies with it, so nothing
 * outlives the browser session and nothing reaches disk: the raw bytes a verdict carries for the
 * in-thread trace are deliberately dropped here, because a mailbox is not ours to keep. What stays
 * is what was EXTRACTED — the outcome, the figures, the destination, and the two traces that say
 * how they were reached.
 */

import type { MessageVerdict } from "./messages"

/** Bounded so a long session cannot grow without limit. Oldest goes first. */
const KEEP = 50

export interface JournalEntry {
  id: string
  /** Milliseconds since the epoch, stamped when the read finished. */
  at: number
  outcome: string
  reason: string
  signed: boolean
  aligned: boolean
  signingDomain: string | null
  payeeDomain: string | null
  payee: MessageVerdict["payee"]
  repair: string | null
  rebuilt: boolean
  amount: { value: string; currency: string; source: string } | null
  iban: string | null
  ukAccount: { accountNumber: string; sortCode: string } | null
  accountName: string | null
  payoutSource: string | null
  reference: string | null
  /** The signature trace, then the parse trace. */
  log: string[]
  parse: string[]
}

const entries: JournalEntry[] = []

/** Records one verdict, replacing an earlier read of the same message. */
export function record(verdict: MessageVerdict, at: number): void {
  const { raw: _raw, ...rest } = verdict
  const existing = entries.findIndex((e) => e.id === verdict.id)
  if (existing !== -1) entries.splice(existing, 1)
  entries.push({ ...rest, at })
  if (entries.length > KEEP) entries.splice(0, entries.length - KEEP)
}

/** Newest first, which is the order a reader wants them. */
export function journal(): JournalEntry[] {
  return [...entries].reverse()
}

export function clearJournal(): void {
  entries.length = 0
}
