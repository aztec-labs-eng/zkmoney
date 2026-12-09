import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { DeployReporter } from "@aztec-labs/aztec/deploy"
import { CLAIM_FPC_FUNDING, Network } from "@obsidion/core/constants"

export const funding = CLAIM_FPC_FUNDING[Network.TESTNET]
const maxAttempts = 3
export const word = /^0x[0-9a-f]{64}$/
const nonzeroWord = (value: unknown): value is string =>
  typeof value === "string" && word.test(value) && !/^0x0+$/.test(value)

type Claim = { claimAmount: string; claimSecret: string; messageLeafIndex: string }
export type Journal = {
  version: 1
  identity: string
  startedAt: number
  attempts: number
} & (
  | { status: "running"; claim?: Claim; txHash?: string }
  | { status: "pending"; claim: Claim }
  | { status: "complete"; txHash: string; completedAt: number }
)

type Snapshot = { value: unknown; etag: string }
export type JournalStore = {
  read: () => Snapshot | undefined
  write: (value: Journal, etag?: string) => string
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object")
  }
  return value as Record<string, unknown>
}

function claim(value: unknown): Claim {
  const record = object(value)
  if (
    record.claimAmount !== funding.initial.toString() ||
    !nonzeroWord(record.claimSecret) ||
    typeof record.messageLeafIndex !== "string" ||
    !/^(0|[1-9]\d{0,19})$/.test(record.messageLeafIndex) ||
    BigInt(record.messageLeafIndex) >= 2n ** 64n
  ) {
    throw new Error("Invalid or over-limit ClaimFPC recovery record")
  }
  return record as Claim
}

function journal(value: unknown): Journal {
  const r = object(value)
  if (
    r.version !== 1 ||
    typeof r.identity !== "string" ||
    typeof r.startedAt !== "number" ||
    !Number.isSafeInteger(r.startedAt) ||
    r.startedAt <= 0 ||
    typeof r.attempts !== "number" ||
    !Number.isInteger(r.attempts) ||
    r.attempts < 1 ||
    r.attempts > maxAttempts
  ) {
    throw new Error("Invalid ClaimFPC journal")
  }
  switch (r.status) {
    case "pending":
      claim(r.claim)
      if (r.txHash !== undefined) {
        throw new Error("A pending ClaimFPC recovery must not carry an unresolved transaction hash")
      }
      break
    case "running":
      if (r.claim !== undefined) claim(r.claim)
      if (r.txHash !== undefined && !nonzeroWord(r.txHash)) {
        throw new Error("Invalid running ClaimFPC transaction hash")
      }
      break
    case "complete":
      if (
        !nonzeroWord(r.txHash) ||
        typeof r.completedAt !== "number" ||
        !Number.isSafeInteger(r.completedAt) ||
        r.completedAt < r.startedAt
      ) {
        throw new Error("ClaimFPC journal has no completed transaction")
      }
      break
    default:
      throw new Error("Invalid ClaimFPC journal status")
  }
  return r as Journal
}

export function frameworkClaim(value: unknown, recipient: string): unknown {
  return object(object(value).pendingClaims)[`fund:${recipient}`]
}

export async function fundClaimFpc(options: {
  identity: string
  recipient: string
  stateDir: string
  store: JournalStore
  balance: () => Promise<bigint>
  now: () => number
  run: (reporter: DeployReporter) => Promise<unknown>
  waitForCheckpoint: (txHash: string) => Promise<void>
  allowRecovery?: boolean
}): Promise<
  | "resumed"
  | "confirmed"
  | "balance-sufficient"
  | "already-complete"
  | "new-deposits-blocked"
  | "recovery-required"
> {
  const { identity, recipient, stateDir, store } = options
  const snapshot = store.read()
  const previous = snapshot && journal(snapshot.value)
  const confirm = async (
    active: Extract<Journal, { status: "running" }>,
    txHash: string,
    etag: string,
  ) => {
    await options.waitForCheckpoint(txHash)
    const { identity, startedAt, attempts } = active
    store.write(
      {
        version: 1,
        identity,
        startedAt,
        attempts,
        status: "complete",
        txHash,
        completedAt: options.now(),
      },
      etag,
    )
  }
  if (previous?.status === "running") {
    if (previous.identity !== identity || !previous.txHash) {
      throw new Error("ClaimFPC funding has an unresolved attempt; protected recovery is required")
    }
    if (!options.allowRecovery) return "recovery-required"
    await confirm(previous, previous.txHash, snapshot!.etag)
    return "confirmed"
  }
  if (previous?.status === "complete") return "already-complete"
  const pending = previous?.status === "pending" ? previous : undefined
  if (pending && (pending.identity !== identity || pending.attempts >= maxAttempts)) {
    throw new Error("ClaimFPC recovery belongs to another target or exhausted its attempts")
  }
  if (pending && !options.allowRecovery) return "recovery-required"
  if ((await options.balance()) >= funding.bridgeBelow) {
    if (pending)
      throw new Error("ClaimFPC balance recovered with a claim pending; verify its receipt")
    return "balance-sufficient"
  }
  if (!pending) return "new-deposits-blocked"

  writeFileSync(
    join(stateDir, "state.json"),
    JSON.stringify({ pendingClaims: { [`fund:${recipient}`]: pending.claim } }),
    { mode: 0o600, flag: "wx" },
  )
  let active: Extract<Journal, { status: "running" }> = {
    ...pending,
    status: "running",
    attempts: pending.attempts + 1,
  }
  let etag = store.write(active, snapshot!.etag)
  let attempted = false
  await options.run({
    onBridge(event) {
      if (event.recipient.toString() !== recipient || event.amount !== funding.initial) {
        throw new Error("Unexpected ClaimFPC funding recipient or amount")
      }
      if (attempted || !event.reused) throw new Error("Only the saved ClaimFPC claim may be sent")
      attempted = true
    },
    onUnitSettled(unit, result) {
      if (!attempted || unit.kind !== "fund") return
      const txHash = result.txHash?.toString()
      if (!nonzeroWord(txHash) || active.txHash) {
        throw new Error("Unexpected ClaimFPC funding receipt")
      }
      const saved = { ...active, txHash }
      etag = store.write(saved, etag)
      active = saved
    },
  })
  if (!active.txHash) throw new Error("No ClaimFPC claim transaction hash was returned")
  await confirm(active, active.txHash, etag)
  return "resumed"
}
