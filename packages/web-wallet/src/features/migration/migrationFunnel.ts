/**
 * Upgrade funnel reporters (ZKM-1730): the prompt, a start, each stage's first entry and the end, or
 * a stop and a restart. Each step goes as a consented event with the device's analytics id, and the
 * prompt, start, end and stop also as identifier-free counts on the onboarding stream, which no
 * consent answer turns off. No event carries an amount, address, tag, hash or nullifier.
 *
 * The times live in this browser's wallet store, per account, so an upgrade that ends in a later
 * page load reports its true duration and the page loads it took.
 */
import { useEffect } from "react"
import type { MetadataMigrationPhase, MetadataMigrationRecord } from "@obsidion/front-core"
import { fireEvent, fireOnboardingEvent } from "../../lib/analytics"
import { firstInTab } from "../../lib/trafficSource"
import { walletStorage } from "../../platform/storage/walletStorage"
import { lap } from "../onboarding/registrationFunnel"

/** The run phases a stage event names. */
const STAGES: Partial<Record<MetadataMigrationPhase, MigrationStage>> = {
  preparing: "preparing",
  broadcasting: "broadcasting",
  awaitingMessages: "awaiting_messages",
  subscribing: "subscribing",
  recovering: "recovering",
  arriving: "arriving",
  waiting: "waiting",
}

/** `check`: the check that offers the upgrade failed, before any run. */
export const MIGRATION_STAGES = [
  "check",
  "preparing",
  "broadcasting",
  "awaiting_messages",
  "subscribing",
  "recovering",
  "arriving",
  "waiting",
] as const
export type MigrationStage = (typeof MIGRATION_STAGES)[number]

export const MIGRATION_STOP_CODES = [
  "approval_needed",
  "wrong_account",
  "reverted",
  "recipient",
  "passkey_refused",
  "stale_plan",
  "check_failed",
  "unknown",
] as const
export type MigrationStopCode = (typeof MIGRATION_STOP_CODES)[number]

const HALT_CODES: Record<NonNullable<MetadataMigrationRecord["halt"]>, MigrationStopCode> = {
  account: "wrong_account",
  reverted: "reverted",
  recipient: "recipient",
}

/** What the bell reports for an upgrade that waits for the user. */
export type MigrationStop = "needsAttention" | "needsApproval" | "failed"

interface Funnel {
  startedAt?: number
  legs?: number
  /** Page loads that saw the upgrade unfinished, its start's included. */
  sessions?: number
  /** The last time the upgrade moved or stopped in this browser. */
  activeAt?: number
  stage?: MigrationStage
  stages?: MigrationStage[]
  /** The stop last reported, so each is reported once. */
  stop?: string
}

const key = (account: string) => `analytics.migrationFunnel/${account.toLowerCase()}`

/** Accounts whose unfinished upgrade this page load counted. */
const counted = new Set<string>()

/** A new page load, for tests: the wallet store stays. */
export function __newPageLoadForTests(): void {
  counted.clear()
}

function load(account: string): Funnel {
  try {
    return (JSON.parse(walletStorage.getItem(key(account)) ?? "{}") as Funnel) ?? {}
  } catch {
    return {}
  }
}

function save(account: string, funnel: Funnel | undefined): void {
  try {
    if (funnel) walletStorage.setItem(key(account), JSON.stringify(funnel))
    else walletStorage.removeItem(key(account))
  } catch {
    // The next step then reports without the times.
  }
}

/** Analytics must never break the upgrade. */
function safely(report: () => void): void {
  try {
    report()
  } catch {
    // Dropped.
  }
}

/** The offer is on screen; once per tab. `legs` counts the old versions whose funds it moves. */
export function reportMigrationPromptShown(
  account: string,
  trigger: "auto" | "click",
  legs: number,
): void {
  safely(() => {
    if (!firstInTab(`migration_prompt_shown:${account.toLowerCase()}`)) return
    fireEvent("migration_prompt_shown", { trigger, legs })
    fireOnboardingEvent("migration_count_shown")
  })
}

export function reportMigrationDismissed(exit: "withdraw" | "closed"): void {
  safely(() => fireEvent("migration_prompt_dismissed", { exit }))
}

/** The user's own start: the first one starts the upgrade's clock, a later one resumes it. */
export function reportMigrationStart(account: string, legs: number, now = Date.now()): void {
  safely(() => {
    const funnel = load(account)
    if (funnel.startedAt === undefined) {
      counted.add(account.toLowerCase())
      save(account, { startedAt: now, legs, sessions: 1, activeAt: now, stages: [] })
      fireEvent("migration_started", { legs })
      fireOnboardingEvent("migration_count_started")
      return
    }
    const gap = funnel.activeAt === undefined ? undefined : lap(now - funnel.activeAt)
    save(account, { ...funnel, activeAt: now, stop: undefined })
    fireEvent("migration_resumed", { stage: funnel.stage, gap_ms: gap })
  })
}

/** A page load that sees the upgrade unfinished counts once. */
export function countMigrationSession(account: string): void {
  safely(() => {
    if (counted.has(account.toLowerCase())) return
    const funnel = load(account)
    if (funnel.startedAt === undefined) return
    counted.add(account.toLowerCase())
    save(account, { ...funnel, sessions: (funnel.sessions ?? 0) + 1 })
  })
}

/** The first entry into each stage, timed from the start. */
export function reportMigrationStage(
  account: string,
  phase: MetadataMigrationPhase,
  now = Date.now(),
): void {
  safely(() => {
    const stage = STAGES[phase]
    const funnel = load(account)
    if (!stage || funnel.startedAt === undefined) return
    const stages = funnel.stages ?? []
    if (!stages.includes(stage)) {
      fireEvent("migration_stage", { stage, since_start_ms: lap(now - funnel.startedAt) })
    }
    if (funnel.stage === stage && stages.includes(stage)) return
    save(account, {
      ...funnel,
      stage,
      stages: stages.includes(stage) ? stages : [...stages, stage],
      activeAt: now,
    })
  })
}

export function migrationStopCode(
  stop: MigrationStop,
  record: MetadataMigrationRecord | null | undefined,
): MigrationStopCode {
  if (stop === "failed") return "check_failed"
  if (stop === "needsApproval") return "approval_needed"
  if (record?.halt) return HALT_CODES[record.halt] ?? "unknown"
  if (record?.refused) return "passkey_refused"
  if (record?.stale) return "stale_plan"
  return "unknown"
}

/** An upgrade that waits for the user, or a check that failed; each stop once. */
export function reportMigrationStop(
  account: string,
  stop: MigrationStop,
  record: MetadataMigrationRecord | null | undefined,
  now = Date.now(),
): void {
  safely(() => {
    const code = migrationStopCode(stop, record)
    const funnel = load(account)
    const mark = `${stop === "failed" ? "check" : record?.id ?? "run"}:${code}`
    if (funnel.stop === mark) return
    const stage: MigrationStage = stop === "failed" ? "check" : funnel.stage ?? "preparing"
    save(account, { ...funnel, stop: mark, activeAt: now })
    fireEvent("migration_needs_attention", { stage, code })
    fireOnboardingEvent("migration_count_failed", { stage, code })
  })
}

/** The upgrade this browser started ended; its times are then dropped. */
export function reportMigrationCompleted(account: string, now = Date.now()): void {
  safely(() => {
    const funnel = load(account)
    if (funnel.startedAt === undefined) return
    save(account, undefined)
    fireEvent("migration_completed", {
      duration_ms: lap(now - funnel.startedAt),
      legs: funnel.legs,
      sessions: funnel.sessions ?? 1,
    })
    fireOnboardingEvent("migration_count_completed")
  })
}

/**
 * The mount's view of the upgrade: the run record it shows, what the bell reports as waiting for
 * the user, and whether the upgrade is done.
 */
export function useMigrationFunnel({
  account,
  record,
  stop,
  done,
}: {
  account?: string
  record: MetadataMigrationRecord | null
  stop?: string
  done: boolean
}): void {
  const phase = record?.phase
  useEffect(() => {
    if (account) countMigrationSession(account)
  }, [account])
  useEffect(() => {
    if (account && phase) reportMigrationStage(account, phase)
  }, [account, phase])
  useEffect(() => {
    if (account && (stop === "needsAttention" || stop === "needsApproval" || stop === "failed"))
      reportMigrationStop(account, stop, record)
  }, [account, stop, record])
  useEffect(() => {
    if (account && done) reportMigrationCompleted(account)
  }, [account, done])
}
