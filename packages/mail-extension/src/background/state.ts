/**
 * Scan state, in `chrome.storage.local`.
 *
 * The service worker is killed after ~30s idle, so nothing about a scan may live in a module
 * variable: storage is the only place a job survives to the next wake-up.
 */

import type { MessageRef } from "../gmail/protocol"
import type { ScanPhase, ScanRecord } from "./messages"

const JOB_KEY = "scan.job"
const RECORDS_KEY = "scan.records"

/** Enough to review a scan in the popup, and far below the 10MB storage.local quota. */
const MAX_RECORDS = 500

export interface ScanJob {
  id: string
  phase: ScanPhase
  /** Listed but not yet fetched. */
  pending: MessageRef[]
  discovered: number
  processed: number
  failed: number
  startedAt: number
  updatedAt: number
  error?: string
}

export async function readJob(): Promise<ScanJob | null> {
  const stored = await chrome.storage.local.get(JOB_KEY)
  return (stored[JOB_KEY] as ScanJob | undefined) ?? null
}

export async function writeJob(job: ScanJob): Promise<ScanJob> {
  const stamped: ScanJob = { ...job, updatedAt: Date.now() }
  await chrome.storage.local.set({ [JOB_KEY]: stamped })
  return stamped
}

export async function clearJob(): Promise<void> {
  await chrome.storage.local.remove(JOB_KEY)
}

export async function readRecords(): Promise<ScanRecord[]> {
  const stored = await chrome.storage.local.get(RECORDS_KEY)
  return (stored[RECORDS_KEY] as ScanRecord[] | undefined) ?? []
}

/**
 * Append, keyed by message id. A worker killed between writing records and advancing the job
 * refetches the same batch on resume, so the same id must not land twice.
 */
export async function appendRecords(records: ScanRecord[]): Promise<void> {
  const existing = await readRecords()
  const merged = new Map(existing.map((record) => [record.id, record]))
  for (const record of records) merged.set(record.id, record)
  const kept = [...merged.values()].slice(-MAX_RECORDS)
  await chrome.storage.local.set({ [RECORDS_KEY]: kept })
}

export async function clearRecords(): Promise<void> {
  await chrome.storage.local.remove(RECORDS_KEY)
}
