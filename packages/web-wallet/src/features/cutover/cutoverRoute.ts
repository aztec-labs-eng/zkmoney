/**
 * Which cutover screen opens on launch, from the Notes table of the Figma "Migration" page
 * (306:21092). Pure, so the table is testable.
 */
import type { MetadataMigrationPhase, MetadataMigrationRecord } from "@obsidion/front-core"
import type { UpgradeState } from "../migration/migrationDialog"
import { upgradingCopy } from "./cutoverCopy"
import type { Step } from "./parts"

export type CutoverScreen =
  /** M0: the web during the window. */
  | "maintenance"
  /** D1: the desktop app during the window, upgrade greyed, withdrawal open. */
  | "window"
  /** 1 · Choose, or its waiting variant while v6 has no proven epoch. */
  | "choose"
  /** 3 and 4: a run going, with or without this tab. */
  | "upgrading"
  /** S1: left before anything was sent. */
  | "stopped"
  /** S2: stopped after something was sent. */
  | "finish"
  /** Nothing of the cutover's to show: Home. */
  | "home"

export interface CutoverInputs {
  /** This build freezes at the window: the v5 wallet. */
  freezes: boolean
  /** The desktop app, which keeps its exits through the window. */
  desktop: boolean
  now: number
  freezeAt: number
  windowEnds: number
  upgrade: UpgradeState
  record: Pick<MetadataMigrationRecord, "phase" | "bootstrapTx" | "subscriptionTx"> | null
  /** Nothing on the old version to move: the account opens Home. */
  empty: boolean
}

/** Something of the run reached the chain: a stop after this resumes rather than restarts. */
export function published(record: CutoverInputs["record"]): boolean {
  return !!record && (!!record.bootstrapTx || !!record.subscriptionTx)
}

const RUNNING: ReadonlySet<MetadataMigrationPhase> = new Set([
  "preparing",
  "broadcasting",
  "funding",
  "awaitingMessages",
  "subscribing",
  "recovering",
  "arriving",
])

export function cutoverScreen(s: CutoverInputs): CutoverScreen {
  if (s.freezes && s.now >= s.freezeAt) {
    if (s.now < s.windowEnds || !s.desktop) return s.desktop ? "window" : "maintenance"
    return "window"
  }
  switch (s.upgrade) {
    case "offered":
      return s.empty ? "home" : "choose"
    case "running":
    case "finishing":
      return "upgrading"
    case "stopped":
      if (s.record && RUNNING.has(s.record.phase)) return "upgrading"
      return published(s.record) ? "finish" : "stopped"
    default:
      return "home"
  }
}

/** Where a run stands, as the Upgrading page draws it (Figma 389:31309). */
export function upgradeProgress(
  phase: MetadataMigrationPhase | undefined,
  approvals?: { approved: number; total: number },
): { percent: number; step: 0 | 1 | 2; caption: string } {
  switch (phase) {
    case undefined:
    case "preparing":
    case "needsApproval":
    case "needsAttention": {
      const share = approvals && approvals.total ? approvals.approved / approvals.total : 0
      return { percent: 1 + Math.round(30 * share), step: 0, caption: upgradingCopy.withdrawing }
    }
    case "broadcasting":
      return { percent: 33, step: 0, caption: upgradingCopy.withdrawing }
    case "funding":
      return { percent: 38, step: 1, caption: upgradingCopy.left(3) }
    case "awaitingMessages":
      return { percent: 50, step: 1, caption: upgradingCopy.left(3) }
    case "subscribing":
      return { percent: 60, step: 1, caption: upgradingCopy.left(2) }
    case "recovering":
      return { percent: 70, step: 1, caption: upgradingCopy.left(2) }
    case "arriving":
      return { percent: 85, step: 2, caption: upgradingCopy.left(2) }
    case "done":
    default:
      return { percent: 100, step: 2, caption: upgradingCopy.left(0) }
  }
}

export function upgradeSteps(step: 0 | 1 | 2, failedStep?: number): Step[] {
  return upgradingCopy.steps.map((title, i) => {
    const failed = failedStep === i
    const state = i < step ? "done" : i === step ? "active" : "pending"
    return {
      title,
      state,
      failed,
      status: failed
        ? upgradingCopy.didNotComplete
        : state === "done"
        ? upgradingCopy.done
        : state === "active"
        ? upgradingCopy.inProgress(2)
        : undefined,
    }
  })
}
