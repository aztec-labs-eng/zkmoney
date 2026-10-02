/**
 * Where an address's broadcast stands, for the row that shows it beside the address: built from
 * the ledger's job, its operation's proving start, and the prover's stage events.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { needsAttention } from "@obsidion/front-core"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { getOperationStore } from "../operations/operations"
import { WAITING_FOR_REGISTRATION, WAITING_FOR_UNLOCK, getBroadcastLedger } from "./broadcasts"

export type BroadcastStatus =
  | { kind: "published" }
  /** Owed, behind another broadcast or about to start. */
  | { kind: "waiting" }
  | { kind: "proving"; stage: ProvingStage | null; startedAt?: number }
  | { kind: "unlock" }
  | { kind: "registration" }
  | { kind: "retrying"; retryAt: number }
  /** Failed too often to retry on its own: the user retries it. */
  | { kind: "attention" }

function statusOf(address: string): BroadcastStatus | undefined {
  const job = getBroadcastLedger().get(address)
  if (!job) return undefined
  if (job.state === "landed") return { kind: "published" }
  if (job.state === "proving" || job.state === "sent") {
    const op = job.operationId ? getOperationStore().get(job.operationId) : null
    const stage = job.operationId
      ? provingProgress.getCurrentStageSnapshot(job.operationId)?.stage ?? null
      : null
    return { kind: "proving", stage, startedAt: op?.provingStartedAt }
  }
  if (needsAttention(job)) return { kind: "attention" }
  if (job.lastError === WAITING_FOR_UNLOCK) return { kind: "unlock" }
  if (job.lastError === WAITING_FOR_REGISTRATION) return { kind: "registration" }
  if (job.failures > 0 && job.retryAt !== undefined)
    return { kind: "retrying", retryAt: job.retryAt }
  return { kind: "waiting" }
}

function subscribe(onChange: () => void): () => void {
  const offLedger = getBroadcastLedger().onListChanged(onChange)
  const offOps = getOperationStore().onListChanged(onChange)
  provingProgress.on("stage-start", onChange)
  return () => {
    offLedger()
    offOps()
    provingProgress.off("stage-start", onChange)
  }
}

/** The address's broadcast status, with a clock that ticks while it proves or waits to retry. */
export function useBroadcastStatus(address: string | undefined): {
  status: BroadcastStatus | undefined
  now: number
  retry: () => void
} {
  const key = useSyncExternalStore(subscribe, () =>
    address ? JSON.stringify(statusOf(address) ?? null) : "null",
  )
  const status = JSON.parse(key) as BroadcastStatus | null
  const [now, setNow] = useState(() => Date.now())
  const ticking = status?.kind === "proving" || status?.kind === "retrying"
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const retry = useCallback(() => {
    if (address) void getBroadcastLedger().retryNow(address)
  }, [address])
  return { status: status ?? undefined, now, retry }
}

const STAGE: Record<ProvingStage, string> = {
  [ProvingStage.Simulating]: "Preparing transaction…",
  [ProvingStage.Witgen]: "Preparing transaction…",
  [ProvingStage.Proving]: "Proving privately…",
  [ProvingStage.Mining]: "Publishing your address…",
}

const seconds = (ms: number) => `${Math.max(0, Math.ceil(ms / 1000))}s`

/** The row's line. Proposed copy, pending review. */
export function broadcastStatusLine(status: BroadcastStatus, now: number): string {
  switch (status.kind) {
    case "published":
      return "Address published"
    case "waiting":
      return "Publishing your address shortly"
    case "proving": {
      const label = status.stage ? STAGE[status.stage] : "Publishing your address…"
      return status.startedAt ? `${label} ${seconds(now - status.startedAt)}` : label
    }
    case "unlock":
      return "Unlock your wallet to publish this address"
    case "registration":
      return "Publishes once your tag is registered"
    case "retrying":
      return `Couldn't publish yet. Trying again in ${seconds(status.retryAt - now)}`
    case "attention":
      return "Couldn't publish this address"
  }
}
