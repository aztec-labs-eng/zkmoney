/**
 * A proof's progress, wherever the reader is looking.
 *
 * The queue is in `chrome.storage.local`, which the card, the popup and the pay page can all reach,
 * so `chrome.storage.onChanged` is the one channel they share and this is the one wording they use.
 */

import { STAGES } from "../offscreen/protocol"
import { INDEX_KEY, jobKey, readJob, readJobs, resultKey, type ProofJob } from "./store"

/** A leaf is about a minute, so between two of them the elapsed figure has to move on its own. */
const TICK_MS = 1_000

type Changes = Record<string, chrome.storage.StorageChange>

const isLive = (job: ProofJob | null): boolean =>
  job?.status === "queued" || job?.status === "running"

/** Whether some other message's proof is the one the document is working on. */
export async function behindAnother(id: string): Promise<boolean> {
  return (await readJobs()).some((job) => job.id !== id && job.status === "running")
}

/** One message's proof. Fires on its job, on the proof it finishes to, and while it runs. */
export function watchJob(id: string, onChange: (job: ProofJob | null) => void): () => void {
  return watch(
    (changes) => jobKey(id) in changes || resultKey(id) in changes,
    () => readJob(id),
    isLive,
    onChange,
  )
}

/** Every job, in the order they were asked for. */
export function watchQueue(onChange: (jobs: ProofJob[]) => void): () => void {
  return watch(
    (changes) =>
      INDEX_KEY in changes || Object.keys(changes).some((k) => k.startsWith("prove.job.")),
    () => readJobs(),
    (jobs) => jobs.some(isLive),
    onChange,
  )
}

function watch<T>(
  matches: (changes: Changes) => boolean,
  read: () => Promise<T>,
  live: (value: T) => boolean,
  onChange: (value: T) => void,
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const pull = (): void => {
    void read().then((value) => {
      if (stopped) return
      onChange(value)
      clearTimeout(timer)
      if (live(value)) timer = setTimeout(pull, TICK_MS)
    })
  }
  const listener = (changes: Changes, area: string): void => {
    if (area === "local" && matches(changes)) pull()
  }
  chrome.storage.onChanged.addListener(listener)
  // A surface that opens mid-run shows the run rather than waiting for the next report.
  pull()
  return () => {
    stopped = true
    clearTimeout(timer)
    chrome.storage.onChanged.removeListener(listener)
  }
}

/** Stages during which a proof count means something. */
const COUNTED = new Set<string>([STAGES.proving, STAGES.stream, STAGES.pages])

/**
 * What a proof is doing, in one line, with no trailing stop so a caller can add a sentence.
 *
 * The stage is the prover's own word. The proof count goes beside it only while proofs are being
 * made, and names the one being worked on rather than the ones behind it. Where the run went, and
 * whether the reader chose that or the keeper found it, is said once it is done.
 */
export function proofLine(job: ProofJob, now = Date.now(), behind = false): string {
  switch (job.status) {
    case "queued":
      return behind ? "Queued behind another invoice's proof" : "Queued, waiting for the prover"
    case "running": {
      const at =
        COUNTED.has(job.note) && job.total > 0
          ? ` ${Math.min(job.done + 1, job.total)} of ${job.total}`
          : ""
      const on = job.where === "remote" ? ", on the proving service" : ""
      return `${sentence(job.note)}${at}${since(job.startedAt, now)}${on}`
    }
    case "done":
      return job.resultBytes > 0
        ? `Proved in ${elapsed(job.finishedAt, job.startedAt)}, ${where(job)}`
        : "Proved, and the proof was dropped to save space"
    case "failed":
      return `Proving stopped: ${job.error ?? "no reason given"}`
  }
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

function where(job: ProofJob): string {
  if (job.where === "remote") {
    return job.via === "discovered"
      ? "by the proving service the extension found"
      : "by the proving service"
  }
  if (job.via === "fallback") {
    return `in this browser, as ${job.fallbackReason ?? "no proving service answered"}`
  }
  return "entirely in this browser"
}

function since(startedAt: number | null, now: number): string {
  return startedAt === null ? "" : `, ${duration(now - startedAt)}`
}

function elapsed(finishedAt: number | null, startedAt: number | null): string {
  return finishedAt === null || startedAt === null
    ? "under a minute"
    : duration(finishedAt - startedAt)
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const rest = seconds % 60
  return rest === 0 ? `${seconds / 60}m` : `${Math.floor(seconds / 60)}m ${rest}s`
}
