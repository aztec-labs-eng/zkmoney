/**
 * The vocabulary for one background proof of one invoice.
 *
 * Proving an 8.9M-gate circuit takes minutes, so nothing waits on it: the scanner queues a job, the
 * prover works, and the digest reads the state. Both sides import this so their idea of "proving"
 * cannot drift, which is the only reason it is a file of its own.
 *
 * A job names a message, never carries one. The raw email is re-fetched from Gmail or held in
 * memory for the job's life; the record is metadata, and the proof itself lives behind `proofRef`.
 *
 * `ProofJobState` is about the proof, not about money. An invoice row is unpaid/paid/ignored and a
 * payment intent is intended/escrowed/claimed/refunded/failed; a proof job is only ever queued,
 * proving, proven or failed, and a proven invoice is not a paid one.
 */

export const PROOF_JOB_STATES = ["queued", "proving", "proven", "failed"] as const

export type ProofJobState = (typeof PROOF_JOB_STATES)[number]

/** What the circuit published, kept only once a proof exists. */
export interface ProvenInvoice {
  /** The `amount` public input: the payable total in the currency's minor units, as an integer. */
  amountMinor: string
  /** The `currency` public input, ISO 4217. An amount without it is not a proven total. */
  currency: string
  /** Where the proof and its public inputs are held. Never the proof fields themselves. */
  proofRef: string
}

export interface ProofJob {
  id: string
  tenantId: string
  gmailMessageId: string
  state: ProofJobState
  /** When proving began. Null while queued. */
  startedAt: Date | null
  /** When the job reached `proven` or `failed`. Null until then. */
  finishedAt: Date | null
  /** Why it failed, for a human. Set only in `failed`. */
  error: string | null
  /** Non-null exactly in `proven`: the amount and the proof arrive together or not at all. */
  proven: ProvenInvoice | null
}
