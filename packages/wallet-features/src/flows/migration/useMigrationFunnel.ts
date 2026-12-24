/**
 * Upgrade funnel reporters (ZKM-1730), consented only: the prompt and its answer, a start, each
 * stage's first entry, a failure, a restart and the end. No event carries an amount, address, tag,
 * hash or nullifier.
 *
 * The times live in this browser's wallet store, per account, so an upgrade that ends in a later
 * page load reports its true duration and the page loads it took.
 */
import { useEffect } from "react"
import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  type MetadataMigrationPhase,
  type MetadataMigrationRecord,
  type PlatformTelemetry,
  type WalletPlatform,
  lap,
} from "@obsidion/front-core/headless"

const STAGES: Partial<Record<MetadataMigrationPhase, MigrationStage>> = {
  preparing: "preparing",
  broadcasting: "broadcasting",
  awaitingMessages: "awaiting_messages",
  recovering: "recovering",
  arriving: "arriving",
  waiting: "waiting",
}

/**
 * `check`: the check that offers the upgrade failed, before any run. `subscribing`: an older
 * build's stage, which the saved times of an upgrade it started can hold.
 */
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

/** Wallet error codes a thrown upgrade error reports as is; any other is `unknown`. */
export const MIGRATION_ERROR_CODES = [
  "tx.interrupted",
  "tx.failed",
  "sponsorship.paused",
  "sponsorship.feesTooHigh",
  "sponsorship.allowanceExhausted",
  "wallet.notReady",
  "timeout",
  "invariant",
] as const

export const MIGRATION_STOP_CODES = [
  "reverted",
  "recipient",
  "passkey_refused",
  "stale_plan",
  "check_failed",
  "unknown",
] as const
export type MigrationStopCode = (typeof MIGRATION_STOP_CODES)[number]

/** Who can fix a failure: the user, a new plan, the chain, fees, the network, the check, or no one known. */
export const MIGRATION_FAIL_KINDS = [
  "user",
  "plan",
  "chain",
  "fee",
  "network",
  "check",
  "error",
] as const
export type MigrationFailKind = (typeof MIGRATION_FAIL_KINDS)[number]

export const MIGRATION_PROMPT_ACTIONS = ["shown", "upgrade", "withdraw", "closed"] as const
export type MigrationPromptAction = (typeof MIGRATION_PROMPT_ACTIONS)[number]

const HALT_CODES: Record<NonNullable<MetadataMigrationRecord["halt"]>, MigrationStopCode> = {
  submission: "unknown",
  reverted: "reverted",
  recipient: "recipient",
}

const CODE_KINDS: Record<MigrationStopCode, MigrationFailKind> = {
  passkey_refused: "user",
  recipient: "plan",
  stale_plan: "plan",
  reverted: "chain",
  check_failed: "check",
  unknown: "error",
}

/** What the bell reports for an upgrade that stopped. */
export type MigrationStop = "needsAttention" | "failed"

/** What the reporters reach the front through: its events, the tab's first asks, the device's wallet store and its clock. */
export interface FunnelPlatform {
  telemetry: Pick<PlatformTelemetry, "event" | "firstInTab">
  storage: Pick<WalletPlatform["storage"], "wallet">
  now: () => number
}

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

/** The old deployments' labels, deduplicated, sorted and joined with "+". */
export function migrationSource(labels: readonly string[]): string | undefined {
  return labels.length ? [...new Set(labels)].sort().join("+") : undefined
}

const key = (account: string) => `analytics.migrationFunnel/${account.toLowerCase()}`

/** Accounts whose unfinished upgrade this page load counted. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const counted = new Set<string>()

/** A new page load, for tests: the wallet store stays. */
// eslint-disable-next-line local/test-export -- ZKM-1625
export function __newPageLoadForTests(): void {
  counted.clear()
}

function load(platform: FunnelPlatform, account: string): Funnel {
  const raw = bestEffortSync(
    "storage.unavailable",
    () => platform.storage.wallet.getItem(key(account)),
    null,
  )
  try {
    return (JSON.parse(raw ?? "{}") as Funnel) ?? {}
  } catch {
    return {}
  }
}

/** A failed write leaves the next step to report without the times. */
function save(platform: FunnelPlatform, account: string, funnel: Funnel | undefined): void {
  bestEffortSync(
    "storage.unavailable",
    () => {
      if (funnel) platform.storage.wallet.setItem(key(account), JSON.stringify(funnel))
      else platform.storage.wallet.removeItem(key(account))
    },
    undefined,
  )
}

/** Analytics must never break the upgrade. */
function safely(report: () => void): void {
  bestEffortSync("unknown", report, undefined)
}

/** The offer and each answer to it; `shown` once per tab. */
export function reportMigrationPrompted(
  platform: FunnelPlatform,
  account: string,
  action: MigrationPromptAction,
  props: { source?: string; trigger?: "auto" | "click"; legs: number },
): void {
  safely(() => {
    if (
      action === "shown" &&
      !platform.telemetry.firstInTab(`migration_prompted:${account.toLowerCase()}`)
    )
      return
    platform.telemetry.event("migration_prompted", { action, ...props })
  })
}

/** The user's own start: the first one starts the upgrade's clock, a later one resumes it. */
export function reportMigrationStart(
  platform: FunnelPlatform,
  account: string,
  props: { source?: string; batches?: number; legs: number },
  now = platform.now(),
): void {
  safely(() => {
    const funnel = load(platform, account)
    if (funnel.startedAt === undefined) {
      counted.add(account.toLowerCase())
      save(platform, account, {
        startedAt: now,
        legs: props.legs,
        sessions: 1,
        activeAt: now,
        stages: [],
      })
      platform.telemetry.event("migration_started", props)
      return
    }
    const gap = funnel.activeAt === undefined ? undefined : lap(now - funnel.activeAt)
    save(platform, account, { ...funnel, activeAt: now, stop: undefined })
    platform.telemetry.event("migration_resumed", { stage: funnel.stage, gap_ms: gap })
  })
}

/** A page load that sees the upgrade unfinished counts once. */
export function countMigrationSession(platform: FunnelPlatform, account: string): void {
  safely(() => {
    if (counted.has(account.toLowerCase())) return
    const funnel = load(platform, account)
    if (funnel.startedAt === undefined) return
    counted.add(account.toLowerCase())
    save(platform, account, { ...funnel, sessions: (funnel.sessions ?? 0) + 1 })
  })
}

/** The first entry into each stage, timed from the start. */
export function reportMigrationStage(
  platform: FunnelPlatform,
  account: string,
  phase: MetadataMigrationPhase,
  now = platform.now(),
): void {
  safely(() => {
    const stage = STAGES[phase]
    const funnel = load(platform, account)
    if (!stage || funnel.startedAt === undefined) return
    const stages = funnel.stages ?? []
    if (!stages.includes(stage)) {
      platform.telemetry.event("migration_stage", {
        stage,
        since_start_ms: lap(now - funnel.startedAt),
      })
    }
    if (funnel.stage === stage && stages.includes(stage)) return
    save(platform, account, {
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
  if (record?.halt) return HALT_CODES[record.halt] ?? "unknown"
  if (record?.refused) return "passkey_refused"
  if (record?.stale) return "stale_plan"
  return "unknown"
}

/** The kind of an error the run throws, from its wallet error code. */
export function migrationErrorKind(error: unknown): MigrationFailKind {
  if (!(error instanceof WalletError)) return "error"
  if (error.code.startsWith("sponsorship.")) return "fee"
  if (error.code.startsWith("tx.")) return "chain"
  if (error.code === "timeout") return "network"
  return "error"
}

function fail(
  platform: FunnelPlatform,
  account: string,
  mark: string,
  step: MigrationStage,
  props: object,
  now: number,
) {
  const funnel = load(platform, account)
  if (funnel.stop === mark) return
  save(platform, account, { ...funnel, stop: mark, activeAt: now })
  platform.telemetry.event("migration_step_failed", { step, ...props })
}

/** A run that stopped, once per stop, or a failed check, once per tab. */
export function reportMigrationStop(
  platform: FunnelPlatform,
  account: string,
  stop: MigrationStop,
  record: MetadataMigrationRecord | null | undefined,
  source?: string,
  now = platform.now(),
): void {
  safely(() => {
    const code = migrationStopCode(stop, record)
    const props = { source, kind: CODE_KINDS[code], code }
    if (stop === "failed") {
      if (platform.telemetry.firstInTab(`migration_check_failed:${account.toLowerCase()}`))
        platform.telemetry.event("migration_step_failed", { step: "check", ...props })
      return
    }
    const step = load(platform, account).stage ?? "preparing"
    fail(platform, account, `${record?.id ?? "run"}:${code}`, step, props, now)
  })
}

/** An error the run throws and shows; every one is reported. */
export function reportMigrationError(
  platform: FunnelPlatform,
  account: string,
  error: unknown,
  source?: string,
  now = platform.now(),
): void {
  safely(() => {
    const step = load(platform, account).stage ?? "preparing"
    const code =
      error instanceof WalletError &&
      (MIGRATION_ERROR_CODES as readonly string[]).includes(error.code)
        ? error.code
        : "unknown"
    const props = { source, kind: migrationErrorKind(error), code }
    fail(platform, account, `error:${now}`, step, props, now)
  })
}

/** The upgrade this browser started ended; its times are then dropped. */
export function reportMigrationCompleted(
  platform: FunnelPlatform,
  account: string,
  now = platform.now(),
): void {
  safely(() => {
    const funnel = load(platform, account)
    if (funnel.startedAt === undefined) return
    save(platform, account, undefined)
    platform.telemetry.event("migration_completed", {
      duration_ms: lap(now - funnel.startedAt),
      legs: funnel.legs,
      sessions: funnel.sessions ?? 1,
    })
  })
}

/**
 * The mount's view of the upgrade: the run record it shows, what the bell reports as waiting for
 * the user, the run's source, and whether the upgrade is done.
 */
export function useMigrationFunnel(
  session: { page: { platform: FunnelPlatform } },
  {
    account,
    record,
    stop,
    source,
    done,
  }: {
    account?: string
    record: MetadataMigrationRecord | null
    stop?: string
    source?: string
    done: boolean
  },
): void {
  const { platform } = session.page
  const phase = record?.phase
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (account) countMigrationSession(platform, account)
  }, [platform, account])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (account && phase) reportMigrationStage(platform, account, phase)
  }, [platform, account, phase])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (account && (stop === "needsAttention" || stop === "failed"))
      reportMigrationStop(platform, account, stop, record, source)
  }, [platform, account, stop, record, source])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (account && done) reportMigrationCompleted(platform, account)
  }, [platform, account, done])
}
