import type { MetadataMigrationPhase } from "@obsidion/front-core"
import type { UpgradeStatus } from "./migrationDialog"
import type { UpgradeCheckRecord } from "./upgradeCheck"

/** Every batch is sent: what is left needs no tab and no user. */
export const SENT: ReadonlySet<string> = new Set(["arriving", "done"])

/** What the check has read. */
export interface CheckFacts {
  metadataFlow: boolean
  /** The last probe read the account's old versions. */
  scanned: boolean
  /** The saved runs were read. */
  recordChecked: boolean
  /** Per old version: moves now, is not offered, or is still being quoted (undefined). */
  movable: readonly (boolean | undefined)[]
  /** An old version could not be read in full. */
  probeIncomplete: boolean
  quoteFailed: boolean
  /** A saved run waits to go on. */
  resuming: boolean
  /** This scan's registration check, once it answers. */
  registration?: { needed?: boolean; failed?: boolean }
  /** The sponsored rail still holds the account's registration; undefined until read. */
  railPending: boolean | undefined
  railUnread: boolean
  named: boolean
}

export interface UpgradeCheck {
  checkingMovable: boolean
  scanFailed: boolean
  /** A complete inventory with nothing to move or resume. */
  nothingToMove: boolean
  /** Undefined until this scan's registration check answers. */
  registrationNeeded: boolean | undefined
  registrationFailed: boolean
  /** A named account that would otherwise read as finishing needs this browser's records. */
  askRegisteredHere: boolean
}

/** What the run and the rest of the boot know. */
export interface RunFacts {
  /** The boot probe answered. */
  probed: boolean
  /** This browser holds the account's registration; undefined until read. */
  registeredHere: boolean | undefined
  checkFailed: boolean
  holdingsMissing: boolean
  runActive: boolean
  /** The run the dialog shows goes on without the user. */
  sourceFollowed: boolean
  /** Any run the boot follows to its end. */
  followingRun: boolean
  /** The saved run's phase. */
  phase?: MetadataMigrationPhase
  losesTransaction: boolean
}

/** Only a complete inventory with nothing to move or resume asks about the registration. */
export function selectUpgradeCheck(f: CheckFacts): UpgradeCheck {
  const checkingMovable = f.movable.some((m) => m === undefined)
  const scanFailed = f.probeIncomplete || f.quoteFailed
  const nothingToMove =
    f.scanned && f.recordChecked && !scanFailed && !checkingMovable && !f.resuming
  const asked = nothingToMove && f.metadataFlow
  const registrationNeeded = asked ? f.registration?.needed : false
  return {
    checkingMovable,
    scanFailed,
    nothingToMove,
    registrationNeeded,
    registrationFailed: asked && !!f.registration?.failed,
    askRegisteredHere:
      asked && registrationNeeded === false && f.railPending === true && !f.railUnread && f.named,
  }
}

/** Where the account's upgrade stands, from its check and its run. */
export function selectUpgradeStatus(f: CheckFacts & RunFacts): {
  /** A stopped or interrupted run waits for the user: the bell keeps it until the run moves on. */
  waiting: MetadataMigrationPhase | undefined
  /** A stop while the run is going, which it retries: the user sees only the one it ends on. */
  retrying: boolean
  status: UpgradeStatus
} {
  const c = selectUpgradeCheck(f)
  const offered =
    f.resuming ||
    !!c.registrationNeeded ||
    (c.registrationNeeded === false && f.movable.includes(true))
  const waiting =
    !f.runActive && !f.sourceFollowed && f.resuming && f.phase && !SENT.has(f.phase)
      ? f.phase
      : undefined
  const finishing = c.askRegisteredHere && f.registeredHere === false
  // A probe that read nothing (a sign-out mid-check) settles nothing.
  const settled =
    f.probed &&
    c.nothingToMove &&
    (!f.metadataFlow ||
      (c.registrationNeeded === false &&
        !f.railUnread &&
        (!c.askRegisteredHere || f.registeredHere === true)))
  const state = f.runActive
    ? "running"
    : // A run that waits for the user shows over another source's followed run.
    waiting
    ? "stopped"
    : f.followingRun
    ? "running"
    : // An unread run, registration or holdings is never offered over; an unread residual can wait.
    f.checkFailed || c.registrationFailed || f.holdingsMissing
    ? "failed"
    : // A movable source waits until the saved runs are read, so no run starts over one.
    offered && (f.recordChecked || f.resuming)
    ? "offered"
    : c.scanFailed
    ? "failed"
    : finishing
    ? "finishing"
    : settled
    ? "none"
    : "checking"
  const retrying = (f.runActive || f.sourceFollowed) && f.phase === "needsAttention"
  const phase =
    state === "running"
      ? f.runActive || f.sourceFollowed
        ? retrying
          ? undefined
          : f.phase
        : "arriving"
      : state === "stopped"
      ? f.phase
      : undefined
  return {
    waiting,
    retrying,
    status: {
      state,
      phase,
      registration: f.metadataFlow && (offered || finishing),
      keepOpen: (f.metadataFlow && f.runActive && f.losesTransaction) || undefined,
    },
  }
}

/** What the mount still decides while the run stays in it (ZKM-1625). */
export type MountFacts = Omit<CheckFacts, "scanned" | "probeIncomplete"> &
  Omit<RunFacts, "probed" | "checkFailed"> & {
    /** A follow, or the read of the saved runs, failed. */
    runFailed: boolean
  }

export const NO_RUN: MountFacts = {
  metadataFlow: false,
  recordChecked: false,
  movable: [],
  quoteFailed: false,
  resuming: false,
  railPending: undefined,
  railUnread: true,
  named: false,
  registeredHere: undefined,
  holdingsMissing: false,
  runActive: false,
  sourceFollowed: false,
  followingRun: false,
  losesTransaction: false,
  runFailed: false,
}

/** `movable` compares by its entries. */
export function sameMountFacts(a: MountFacts, b: MountFacts): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof MountFacts)[])
  return [...keys].every((k) =>
    k === "movable"
      ? a.movable.length === b.movable.length && a.movable.every((m, i) => m === b.movable[i])
      : Object.is(a[k], b[k]),
  )
}

/** The check's facts from its record, and the rest from the mount. */
export function upgradeFacts(
  { check, lockFailure }: UpgradeCheckRecord,
  { runFailed, ...mount }: MountFacts,
): CheckFacts & RunFacts {
  const answer = check?.state === "answered" ? check.answer : undefined
  return {
    ...mount,
    scanned: !!answer,
    probed: !!answer,
    probeIncomplete: !!answer?.probeIncomplete,
    checkFailed: runFailed || check?.state === "failed" || !!lockFailure,
  }
}

/** The check read nothing, the wallet locked; a re-check keeps that until it reads. */
export const readNothing = ({ check }: UpgradeCheckRecord): boolean =>
  check?.state !== "answered" && check?.failure?.code === "account.locked"

export const sameStatus = (a: UpgradeStatus, b: UpgradeStatus): boolean =>
  a.state === b.state &&
  a.phase === b.phase &&
  a.registration === b.registration &&
  a.keepOpen === b.keepOpen
