import {
  allowanceCovers,
  backupAddCharged,
  backupAddEta,
  backupAddTiming,
  backupFundingQuote,
  cancellable,
  fundingInFlight,
  fundingLanding,
  fundingSent,
  fundingState,
  rotationAsks,
  rotationLanding,
  rotationPaying,
  rotationStep,
  moveDeclined,
  moveProgress,
  moveSendState,
  operationIndex,
  recoveryState,
  refundProgress,
  sweepGone,
  type AllowanceSnapshot,
  type BackupAddRelease,
  type BackupFundingRow,
  type BackupFundingQuote,
  type BackupFundingSplit,
  type BackupRotationPhase,
  type BackupRotationPlan,
  type BackupRotationRecord,
  type FlowWait,
  type MoveSend,
  type MoveSendState,
  type OperationIndex,
  type OperationRecord,
  type RecordSet,
  type RecoveryState,
  type RotationDrive,
  fasterIsWorthIt,
  type FasterWithdrawal,
  type BackupRotationState,
  type PasskeyPolicy,
} from "@obsidion/front-core/headless"
import type { Hex } from "viem"
import {
  backupFailure,
  charged,
  failureScreen,
  stateFailure,
  type BackupFailure,
  type BackupStep,
  type FailurePasskey,
} from "./backupFailure"
import {
  entryBlocks,
  type EntryAction,
  type EntryBlock,
  type OpenEntryBlock,
} from "../../backupPasskey/backupPasskeyEntry"
import type { EntryFacts } from "./backupPasskeyFacts"
import type { FundFit } from "./fundFitFlow"
import type {
  BackupAddChoice,
  BackupAddOptions,
  BackupDevice,
} from "../identity/backupPasskeyTerms"

export interface BackupKey {
  pubkeyHex: string
  role: "sign-up" | "backup" | "unknown"
  signsHere: boolean
  name?: string
  provider?: string
}

export type KeysRead =
  | undefined
  | "unreadable"
  | "unverified"
  | { keys: readonly BackupKey[]; count: number }

export interface EntryInput {
  allowance: AllowanceSnapshot
  facts: "checking" | "unreadable" | EntryFacts
  railFailed: boolean
  registering?: boolean
  device?: BackupDevice
  place?: BackupAddOptions
}

export type BackupScreenPasskey = FailurePasskey & Pick<PasskeyPolicy, "providerName">

export interface BackupScreenInput {
  keys: KeysRead
  keysRefreshing?: boolean
  saved: BackupRotationState
  deps: "none" | "building" | "ready" | "failed"
  drive?: RotationDrive
  entry?: EntryInput
  fit?: FundFit
  tokens?: MoveTokens
  operations: RecordSet<OperationRecord>
  funding?: BackupFundingRow
  release?: BackupAddRelease
  releaseFailed?: true
  offer?: FasterWithdrawal
  offerLoading?: true
  laptop: boolean
  start?: "intro" | "place"
  picked?: BackupAddChoice
  failure?: { step: BackupStep; error: unknown; attemptId?: string }
  passkey: BackupScreenPasskey
  busy: boolean
  emptyUnder?: string
  cancelled: boolean
  now: number
}

export type BackupStage =
  | "sign"
  | "publish"
  | "pay"
  | "landing"
  | "funded"
  | "final"
  | "installing"
  | "moving"

export interface MoveTokens {
  main: string
  savings: readonly string[]
}

export type MoveRowState = "done" | "sending" | "next" | "confirming" | "todo"

export type BackupMoveRow =
  | { kind: "links"; count: number; state: MoveRowState }
  | { kind: "funds" | "main" | "savings" | "other"; state: MoveRowState }

export interface BackupProgress {
  step: 2 | 3 | 4
  stage: BackupStage
  refunds?: { landed: number; total: number }
  moved?: { included: number; total: number }
  relanding?: true
  out?: number
  rows?: readonly BackupMoveRow[]
  automatic?: true
  asks?: number | "several"
}

export type BackupDelay = "route" | "uses" | "late"

export interface BackupPayFacts extends BackupFundingQuote {
  plan: BackupRotationPlan
  fit?: FundFit
  eta?: BackupEtas
  address: string
  approvals: number
  refunds: number
  moves: number
}

export type BackupAddState =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "unreadable" }
  | { kind: "ready"; links: number }
  | {
      kind: "blocked"
      screen: "blocked" | "unavailable" | "firstPasskey"
      block: OpenEntryBlock
      blocks: readonly EntryBlock[]
    }

export type BackupRead = "keys" | "records" | "deps" | "entry"

export type BackupSaved = { securityKey: true } | { manager: string }

export interface IntroCost {
  funding: BackupFundingSplit
  fixed: bigint
}

export interface BackupEtas {
  standard: number
  tipped: number
}

export interface BackupTiming {
  leftMs: number
}

export interface Tracked {
  progress: BackupProgress
  approver?: string
  approverManager?: string
  savedJustNow?: true
  savedIn?: BackupSaved
  paid?: BackupFundingSplit
  checkedAgoMs?: number
  busy: boolean
  checking: boolean
  canCancel: boolean
  failure?: BackupFailure
}

export type BackupScreen =
  | { id: "loading"; rotation: boolean; cancelled?: boolean }
  | {
      id: "keys"
      keys: readonly BackupKey[]
      count: number
      add: BackupAddState
      place?: BackupAddOptions
      device?: BackupDevice
      busy: boolean
      cancelled: boolean
      starting?: true
    }
  | {
      id: "intro"
      links: number
      cost?: IntroCost
      eta: number
      picker: boolean
      device?: BackupDevice
      busy: boolean
    }
  | {
      id: "place"
      place: BackupAddOptions
      opened: BackupAddChoice
      device?: BackupDevice
      busy: boolean
    }
  | { id: "blocked"; blocks: readonly EntryBlock[] }
  | { id: "lowBalance"; need: bigint; have: bigint }
  | { id: "unavailable"; under?: BackupScreen; failure?: BackupFailure }
  | { id: "unreadable"; read: BackupRead; cancelled?: boolean }
  | {
      id: "firstPasskey"
      keys: readonly BackupKey[]
      under?: BackupScreen
      failure?: BackupFailure
    }
  | ({ id: "approve"; pay?: BackupPayFacts; sending?: true; sipa?: string } & Tracked)
  | ({
      id: "adding"
      timing?: BackupTiming
      delay?: BackupDelay
    } & Tracked)
  | ({
      id: "finish"
      ask?: "approve" | "retry"
      approving: boolean
      declined: boolean
      paused: boolean
      linkExpiring: boolean
      delay?: BackupDelay
    } & Tracked)
  | {
      id: "done"
      keys: readonly BackupKey[]
      unlisted?: { savedIn?: BackupSaved }
      paid?: BackupFundingSplit
      failure?: BackupFailure
      relanding?: true
    }
  | {
      id: "recovery"
      state: RecoveryState
      extra: boolean
      damaged: boolean
      deposited?: bigint
      sipa?: string
      recoveryTx?: Hex
      startedAt: number
      empty: boolean
      busy: boolean
      failure?: BackupFailure
    }
  | {
      id: "failed"
      failure: BackupFailure
      under?: BackupScreen
      canCancel: boolean
      busy: boolean
      checking: boolean
      inline?: BackupFailure
    }

export type BackupScreenId = BackupScreen["id"]

export type RotationScreen = Extract<
  BackupScreen,
  { id: "approve" | "adding" | "finish" | "done" | "recovery" | "failed" }
>

export type CancelFrom = "cancel" | "failure_sheet" | "check_passkeys"

export interface BackupActions {
  add(choice?: BackupAddChoice): void
  pick(choice: BackupAddChoice): void
  start(to?: "intro" | "place"): void
  approve(): void
  fund(proverTip?: bigint): void
  approveMove(): void
  retryMove(): void
  check(): void
  cancel(from?: CancelFrom): void
  askCancel(from?: Exclude<CancelFrom, "check_passkeys">): void
  recover(): void
  finish(): void
  dismiss(): void
  retryRead(read: BackupRead): void
  act?(action: EntryAction): void
  close?(): void
  addReady?(): void
}

export interface BackupScreenProps<Id extends BackupScreenId> {
  screen: Extract<BackupScreen, { id: Id }>
  actions: BackupActions
}

const FIXED_USES = 2

const UNREGISTERED_FACTS: EntryFacts = {
  routeLive: true,
  balance: 0n,
  fundingAmount: 0n,
  credited: 0n,
  chunk: { kind: "fits" },
  fits: () => false,
  plan: true,
  moves: 0,
  savingsMoving: false,
  withdrawalInFlight: false,
  links: 0,
  historicBalance: false,
  upgradeUnfinished: false,
}

const TRACKED = [
  "created",
  "signed",
  "published",
  "funded",
  "swept",
  "installed",
  "rerooted",
  "moved",
] as const
type TrackedPhase = (typeof TRACKED)[number]
const tracked = (phase: BackupRotationPhase | undefined): phase is TrackedPhase =>
  (TRACKED as readonly (BackupRotationPhase | undefined)[]).includes(phase)

const rowsOf = (keys: KeysRead) => (typeof keys === "object" ? keys.keys : [])

export const keyName = (key?: Pick<BackupKey, "name" | "provider">): string | undefined =>
  key?.name || key?.provider

export const entryShows = ({ keys, saved }: Pick<BackupScreenInput, "keys" | "saved">): boolean =>
  (keys === "unverified" || (typeof keys === "object" && keys.count === 1)) && saved === null

const TIMED: ReadonlySet<BackupRotationPhase> = new Set<BackupRotationPhase>([
  "published",
  "funded",
  "swept",
  "installed",
])

export const timeShows = (input: Pick<BackupScreenInput, "keys" | "saved" | "start">): boolean => {
  const record = pendingRecord(input.keys, input.saved)
  if (!record) return entryShows(input) && input.start !== undefined
  return record.phase === "attention" ? record.attention === "route" : TIMED.has(record.phase)
}

export const recoveryKey = (record: BackupRotationRecord): string =>
  `${record.attemptId}:${record.recovery?.txHash ?? "held"}`

const dismissed = (saved: BackupRotationState): boolean =>
  typeof saved === "object" && saved !== null && saved.phase === "done" && saved.dismissed === true

export const pendingRecord = (
  keys: KeysRead,
  saved: BackupRotationState,
): BackupRotationRecord | null =>
  keys !== undefined && saved !== null && typeof saved === "object" && !dismissed(saved)
    ? saved
    : null

export const selectAddState = (input: BackupScreenInput): BackupAddState =>
  input.keys === undefined || input.keys === "unreadable"
    ? { kind: "none" }
    : addState(input, input.keys)

export function selectBackupScreen(input: BackupScreenInput): BackupScreen {
  const { keys } = input
  const saved = dismissed(input.saved) ? null : input.saved
  const record = pendingRecord(keys, saved)
  if (record) return rotationScreen(record, input)
  if (saved === "unreadable") return { id: "unreadable", read: "records" }
  const cancelled = saved === null && input.cancelled ? { cancelled: true } : {}
  if (keys === undefined || saved !== null) return { id: "loading", rotation: false, ...cancelled }
  if (keys === "unreadable") return { id: "unreadable", read: "keys", ...cancelled }
  const screen = startScreen(input, keys)
  if (input.failure?.step !== "add") return screen
  return raise(screen, backupFailure(input.failure.error, "add", input.passkey), rowsOf(keys), {
    canCancel: false,
    busy: input.busy,
    checking: false,
  })
}

function startScreen(
  input: BackupScreenInput,
  keys: Exclude<KeysRead, undefined | "unreadable">,
): BackupScreen {
  const add = addState(input, keys)
  const device = input.entry?.device
  const place = placeOf(input)
  const keyList = (starting: boolean): BackupScreen => ({
    id: "keys",
    keys: rowsOf(keys),
    count: typeof keys === "object" ? keys.count : 0,
    add,
    ...(place && { place }),
    ...(device && { device }),
    busy: input.busy,
    cancelled: input.cancelled,
    ...(starting && { starting: true }),
  })
  if (input.start === undefined || add.kind === "none") return keyList(false)
  if (add.kind === "checking") return keyList(true)
  if (add.kind === "unreadable") return { id: "unreadable", read: "entry" }
  if (add.kind === "blocked") {
    if (add.screen === "blocked") return blockedScreen(add.blocks)
    if (add.screen === "unavailable") return { id: "unavailable" }
    return { id: "firstPasskey", keys: rowsOf(keys) }
  }
  const opened = input.entry?.place?.selected
  if (input.start === "place" && place && opened)
    return { id: "place", place, opened, ...(device && { device }), busy: input.busy }
  const facts = typeof input.entry?.facts === "object" ? input.entry.facts : undefined
  const tip = facts ? openingTip(input, facts) : 0n
  const cost: IntroCost | undefined = facts?.quote && {
    funding: { sent: facts.fundingAmount + tip, credited: facts.credited },
    fixed: facts.quote.fixed,
  }
  const etas = addEtas(input)
  if (input.releaseFailed) return { id: "unreadable", read: "entry" }
  if (!etas || input.offerLoading) return keyList(true)
  const eta = tip > 0n ? etas.tipped : etas.standard
  return {
    id: "intro",
    links: add.links,
    ...(cost && { cost }),
    eta,
    picker: place !== undefined,
    ...(device && { device }),
    busy: input.busy,
  }
}

export function blockedScreen(blocks: readonly EntryBlock[]): BackupScreen {
  const open = blocks.filter((block): block is OpenEntryBlock => !block.done)
  const only = open.length === 1 ? open[0] : undefined
  return only?.id === "balance"
    ? { id: "lowBalance", need: only.need, have: only.have }
    : { id: "blocked", blocks }
}

function openingTip({ offer }: BackupScreenInput, facts: EntryFacts): bigint {
  return offer && fasterIsWorthIt(offer) && facts.fits(facts.fundingAmount + offer.proverTip)
    ? offer.proverTip
    : 0n
}

function addState(
  input: BackupScreenInput,
  keys: Exclude<KeysRead, undefined | "unreadable">,
): BackupAddState {
  if (!input.entry || !entryShows(input)) return { kind: "none" }
  const { allowance, railFailed, registering, device } = input.entry
  const verified = keys !== "unverified"
  const facts = verified ? input.entry.facts : UNREGISTERED_FACTS
  if (allowance.status === "unavailable" || facts === "unreadable" || (verified && railFailed))
    return { kind: "unreadable" }
  if (
    input.keysRefreshing ||
    allowance.status !== "ready" ||
    facts === "checking" ||
    !device ||
    (verified && registering === undefined)
  )
    return { kind: "checking" }
  const sessionIsRoot = !verified || keys.keys.some((key) => key.signsHere)
  const blocks = entryBlocks({
    ...facts,
    sessionIsRoot,
    verified,
    registering: registering === true,
    usesLeft: allowanceCovers(allowance.state, FIXED_USES + facts.links + facts.moves),
  })
  const block = blocks.find((b) => !b.done)
  if (block) {
    const screen =
      block.id === "firstPasskey"
        ? "firstPasskey"
        : block.id === "route"
        ? "unavailable"
        : "blocked"
    return { kind: "blocked", screen, block, blocks }
  }
  if (input.laptop && !input.entry.place) return { kind: "checking" }
  return { kind: "ready", links: facts.links }
}

function placeOf({ entry, picked }: BackupScreenInput): BackupAddOptions | undefined {
  const sheet = entry?.place
  const option =
    sheet && (sheet.options.find((o) => o.id === (picked ?? sheet.selected)) ?? sheet.options[0])
  return sheet && option && { ...sheet, selected: option.id }
}

type Context = Pick<Tracked, "busy" | "checking" | "canCancel">

const SAVED_JUST_NOW_MS = 2 * 60_000

type RecordInput = Pick<
  BackupScreenInput,
  "keys" | "tokens" | "release" | "funding" | "fit" | "emptyUnder" | "busy"
> &
  Partial<Pick<BackupScreenInput, "passkey">> & { now?: number; ops: OperationIndex }

type Answer = {
  wait?: FlowWait
  answered: boolean
  approving: boolean
  declined: boolean
  checkedAt?: number
}

const driveOf = (record: BackupRotationRecord, drive?: RotationDrive) =>
  drive?.record.attemptId === record.attemptId ? drive : undefined

function answerOf(record: BackupRotationRecord, drive?: RotationDrive): Answer {
  const resume = drive?.resume
  return {
    ...(resume?.wait && { wait: resume.wait }),
    answered: resume !== undefined || drive?.checkedAt !== undefined,
    approving: drive?.approving ?? false,
    declined: moveDeclined(record) && resume?.wait === "declined",
    ...(drive?.checkedAt !== undefined && { checkedAt: drive.checkedAt }),
  }
}

function savedScreen(
  saved: BackupRotationState,
  operations: RecordSet<OperationRecord>,
  drive?: RotationDrive,
): RotationScreen | undefined {
  if (saved === null || typeof saved !== "object" || dismissed(saved)) return undefined
  if (!operations.loaded || operations.failed) return undefined
  const answer = answerOf(saved, driveOf(saved, drive))
  const idle: Context = { busy: false, checking: false, canCancel: false }
  const ops = operationIndex(operations.records)
  return recordScreen(saved, { keys: undefined, busy: false, ops }, answer, idle)
}

export function selectAddBadge(
  saved: BackupRotationState,
  operations: RecordSet<OperationRecord>,
): "finishSetup" | "pending" | undefined {
  const screen = savedScreen(saved, operations)
  if (!screen) return undefined
  return screen.id === "approve" || screen.id === "adding" || screen.id === "finish"
    ? "finishSetup"
    : "pending"
}

export function promptsLeft({ refunds, moved, out = 0, asks }: BackupProgress): number | "several" {
  if (asks !== undefined) return asks
  if (refunds) return "several"
  return moved ? moved.total - moved.included - out : 1
}

export function promptsLine(left: number | "several"): "none" | "one" | "count" | "several" {
  if (left === "several") return "several"
  return left > 1 ? "count" : left === 1 ? "one" : "none"
}

export function offersClose(screen: BackupScreen): boolean {
  if (screen.id === "adding") return true
  if (screen.id !== "finish") return false
  if (screen.delay && !screen.ask) return true
  if (screen.ask || screen.approving || screen.declined || screen.paused || screen.failure)
    return false
  const left = promptsLeft(screen.progress)
  return screen.linkExpiring || (left !== "several" && left <= 0)
}

export function selectSheetClose(
  saved: BackupRotationState,
  operations: RecordSet<OperationRecord>,
  drive?: RotationDrive,
): "closes" | "holds" | "asks" | "finishes" {
  const screen = savedScreen(saved, operations, drive)
  if (screen?.id === "done" || (screen?.id === "recovery" && screen.state === "recovered"))
    return "finishes"
  if (screen?.id !== "approve" && screen?.id !== "adding" && screen?.id !== "finish")
    return "closes"
  return offersClose(screen) ? "holds" : "asks"
}

function rotationScreen(record: BackupRotationRecord, input: BackupScreenInput): BackupScreen {
  if (input.deps === "none")
    return input.keys === "unreadable"
      ? { id: "unreadable", read: "keys" }
      : { id: "loading", rotation: false }
  if (input.deps === "failed") return { id: "unreadable", read: "deps" }
  if (input.deps === "building") return { id: "loading", rotation: true }
  if (input.operations.failed) return { id: "unreadable", read: "records" }
  if (!input.operations.loaded) return { id: "loading", rotation: true }
  const drive = driveOf(record, input.drive)
  const resume = drive?.resume
  const answer = answerOf(record, drive)
  const ops = operationIndex(input.operations.records)
  const context: Context = {
    busy: input.busy,
    checking: record.phase !== "created" && (resume === undefined || drive?.rechecking === true),
    canCancel: cancellable(record, fundingInFlight(record, ops)),
  }
  const screen = recordScreen(record, { ...input, ops }, answer, context)
  const spent = charged(record, ops)
  const failure: BackupFailure | undefined =
    input.failure?.attemptId === record.attemptId
      ? backupFailure(input.failure.error, input.failure.step, input.passkey, spent)
      : answer.declined
      ? { kind: "declined", step: "move", charged: spent, leftover: false }
      : resume?.error !== undefined
      ? backupFailure(resume.error, "resume", input.passkey, spent)
      : undefined
  if (!failure) return screen
  if (screen.id === "failed") return { ...screen, inline: failure }
  if (screen.id === "recovery" || screen.id === "done" || failureScreen(failure) === "inline")
    return { ...screen, failure }
  return raise(screen, failure, rowsOf(input.keys), context)
}

function raise(
  under: BackupScreen,
  failure: BackupFailure,
  keys: readonly BackupKey[],
  context: Context,
): BackupScreen {
  switch (failureScreen(failure)) {
    case "entry":
      return under
    case "unavailable":
      return { id: "unavailable", under, failure }
    case "firstPasskey":
      return { id: "firstPasskey", keys, under, failure }
    case "failed":
    case "inline":
      return { id: "failed", failure, under, ...context }
  }
}

function recordScreen(
  record: BackupRotationRecord,
  input: RecordInput,
  answer: Answer,
  context: Context,
): RotationScreen {
  const { ops } = input
  const recovery = recoveryState(record, ops)
  if (recovery) return recoveryScreen(record, recovery, input)
  const signer = rowsOf(input.keys).find((key) => key.signsHere)
  const approver = keyName(signer)
  const approverManager = signer?.provider
  const savedIn = savedOf(record, input.passkey)
  const savedJustNow = input.now !== undefined && input.now - record.createdAt < SAVED_JUST_NOW_MS
  const amount = record.fundings.some(
    (f) => fundingSent(f, ops) && (fundingLanding(f, ops) || fundingState(f, ops) === "swept"),
  )
    ? backupAddCharged(record, ops)
    : undefined
  const paid = amount === undefined ? {} : { paid: amount }
  const at = (phase: TrackedPhase): Tracked => ({
    progress: progressAt(record, phase, ops, input.tokens),
    ...(approver && { approver }),
    ...(approverManager && { approverManager }),
    ...(savedIn && { savedIn }),
    ...(savedJustNow && { savedJustNow: true as const }),
    ...paid,
    ...(answer.checkedAt !== undefined &&
      input.now !== undefined && {
        checkedAgoMs: Math.max(0, input.now - answer.checkedAt),
      }),
    ...context,
  })
  const waiting = (phase: TrackedPhase): Extract<BackupScreen, { id: "adding" }> => ({
    id: "adding",
    ...at(phase),
    ...timingOf(record, input, answer.answered),
  })
  const failed = (kind: "changed" | "route" | "corrupt"): RotationScreen => ({
    id: "failed",
    failure: stateFailure(kind, charged(record, ops)),
    ...context,
  })
  switch (record.phase) {
    case "created":
      return { id: "approve", ...at("created") }
    case "signed":
      return {
        id: "approve",
        ...at("signed"),
        ...(record.rotation && { sipa: record.rotation.sipa }),
      }
    case "published":
      if (rotationLanding(record, ops)) return waiting("published")
      return {
        id: "approve",
        ...at("published"),
        ...((answer.wait === "funding" || rotationPaying(record, ops)) &&
          record.plan && { pay: payFacts(record.plan, input) }),
        ...(rotationPaying(record, ops) && { sending: true as const }),
      }
    case "funded":
    case "swept":
    case "installed":
      return waiting(record.phase)
    case "rerooted":
    case "moved":
      return finish(at(record.phase), answer, false)
    case "done": {
      const keys = rowsOf(input.keys)
      const listed = keys.some((key) => hexKey(key.pubkeyHex) === hexKey(record.backup.pubkeyHex))
      return {
        id: "done",
        keys,
        ...(!listed && { unlisted: savedIn ? { savedIn } : {} }),
        ...paid,
        ...(sweepGone(record) && { relanding: true as const }),
      }
    }
    case "conflict":
      return failed("changed")
    case "recovered":
      return recoveryScreen(record, "recovered", input)
    case "attention": {
      const left = tracked(record.suspended) ? record.suspended : undefined
      if (record.attention === "route")
        return left && charged(record, ops) === "funding"
          ? { ...waiting(left), delay: "route" }
          : failed("route")
      if (record.attention === "move" && left) return finish(at(left), answer, true)
      return failed("corrupt")
    }
  }
}

function finish(
  tracker: Tracked,
  { wait, approving, declined }: Answer,
  paused: boolean,
): Extract<BackupScreen, { id: "finish" }> {
  const ask = paused || declined ? "retry" : wait === "approval" ? "approve" : undefined
  return {
    id: "finish",
    ...tracker,
    ...(ask && { ask }),
    approving,
    declined,
    paused,
    linkExpiring: wait === "link",
    ...(wait === "uses" && { delay: "uses" as const }),
  }
}

function recoveryScreen(
  record: BackupRotationRecord,
  state: RecoveryState,
  input: RecordInput,
): RotationScreen {
  const recoveryTx = state !== "held" ? record.recovery?.txHash : undefined
  return {
    id: "recovery",
    state,
    extra: record.suspended === "done",
    damaged: record.attention === "corrupt",
    ...(record.plan?.deposited && { deposited: BigInt(record.plan.deposited) }),
    ...(record.rotation && { sipa: record.rotation.sipa }),
    ...(recoveryTx && { recoveryTx }),
    startedAt: record.createdAt,
    empty: input.emptyUnder === recoveryKey(record),
    busy: input.busy,
  }
}

function savedOf(
  { backup }: BackupRotationRecord,
  passkey: Pick<PasskeyPolicy, "providerName"> | undefined,
): BackupSaved | undefined {
  if (backup.securityKey) return { securityKey: true }
  const manager = passkey?.providerName(backup.prfAaguid)
  return manager ? { manager } : undefined
}

function timingOf(
  record: BackupRotationRecord,
  { now, release, funding, ops }: RecordInput,
  answered: boolean,
): { timing?: BackupTiming; delay?: BackupDelay } {
  if (now === undefined) return {}
  const quoted = backupAddTiming(record, ops, now)
  if (!quoted) return {}
  const eta =
    release && backupAddEta(record, funding, release, now, { tipped: tipped(record.plan) })
  return {
    ...(eta?.remaining && { timing: { leftMs: eta.seconds * 1000 } }),
    ...(quoted.delayed && answered && { delay: "late" as const }),
  }
}

const tipped = (plan?: BackupRotationPlan) => BigInt(plan?.proverTip ?? 0) > 0n

function addEtas({ release, now }: Pick<RecordInput, "release" | "now">): BackupEtas | undefined {
  if (!release || now === undefined) return undefined
  const at = (tipped: boolean) => backupAddEta(undefined, undefined, release, now, { tipped })!
  return { standard: at(false).seconds, tipped: at(true).seconds }
}

const hexKey = (hex: string) => hex.toLowerCase().replace(/^0x/, "")

function payFacts(plan: BackupRotationPlan, input: RecordInput): BackupPayFacts {
  const eta = addEtas(input)
  return {
    ...backupFundingQuote(plan),
    plan,
    ...(input.fit && { fit: input.fit }),
    ...(eta && { eta }),
    address: plan.address,
    approvals: plan.approvals,
    refunds: plan.refunds ?? 0,
    moves: plan.moves,
  }
}

type Send = { state: MoveSendState; effect?: "reverted" }

const joined = (send: MoveSend & { skipped?: true }, ops: OperationIndex): Send => ({
  state: moveSendState(send, ops),
  ...(send.effect && { effect: send.effect }),
})

const sendOpen = (send: Send) =>
  send.state === "claimed" ||
  send.state === "submitted" ||
  (send.state === "included" && send.effect === "reverted")

const nextSend = (sends: readonly Send[]) =>
  sends.some(sendOpen) ? undefined : sends.find((send) => send.state === "planned")

function rowState(own: readonly Send[], next: Send | undefined): MoveRowState {
  if (own.every((send) => send.state === "mined")) return "done"
  if (own.some((send) => send.state === "claimed")) return "sending"
  if (next && own.includes(next)) return "next"
  return own.some((send) => send.state === "submitted" || send.state === "included")
    ? "confirming"
    : "todo"
}

const BALANCES = ["main", "savings", "other"] as const

function moveRows(
  record: Pick<BackupRotationRecord, "move" | "refunds">,
  tokens: MoveTokens,
  ops: OperationIndex,
): BackupMoveRow[] {
  const taken = (record.refunds?.links ?? [])
    .map((link) => joined(link, ops))
    .filter((link) => link.state !== "skipped")
  const run = record.move?.runs.at(-1)
  if (!run) {
    if (taken.every((link) => link.state === "mined")) return []
    return [
      { kind: "links", count: taken.length, state: rowState(taken, nextSend(taken)) },
      { kind: "funds", state: "todo" },
    ]
  }
  const is = (token: string, other?: string) => token.toLowerCase() === other?.toLowerCase()
  const kindOf = (token: string) =>
    is(token, tokens.main)
      ? "main"
      : tokens.savings.some((share) => is(token, share))
      ? "savings"
      : "other"
  const chunks = run.chunks.map((chunk) => ({ ...joined(chunk, ops), token: chunk.token }))
  const next = nextSend(chunks)
  const links: BackupMoveRow[] =
    taken.length > 0 ? [{ kind: "links", count: taken.length, state: "done" }] : []
  return [
    ...links,
    ...BALANCES.flatMap((kind) => {
      const own = chunks.filter((chunk) => kindOf(chunk.token) === kind)
      return own.length > 0 ? [{ kind, state: rowState(own, next) }] : []
    }),
  ]
}

function progressAt(
  record: BackupRotationRecord,
  phase: TrackedPhase,
  ops: OperationIndex,
  tokens?: MoveTokens,
): BackupProgress {
  const relanding = sweepGone(record) ? { relanding: true as const } : {}
  const automatic = record.preauth?.complete ? { automatic: true as const } : {}
  const step = rotationStep(record, phase, ops)
  switch (phase) {
    case "created":
      return { step, stage: "sign" }
    case "signed":
      return { step, stage: "publish" }
    case "published":
      return step === 3 ? { step, stage: "landing", ...automatic } : { step, stage: "pay" }
    case "funded":
      return { step, stage: "funded", ...automatic }
    case "swept":
    case "installed":
      return { step, stage: "final", ...relanding, ...automatic }
    case "rerooted":
    case "moved": {
      const refunds = refundProgress(record)
      const run = moveProgress(record)
      const rows = tokens ? moveRows(record, tokens, ops) : []
      const out = (record.move?.runs.at(-1)?.chunks ?? []).filter(
        (chunk) => moveSendState(chunk, ops) === "submitted",
      ).length
      return {
        step,
        stage: phase === "rerooted" && !record.refunds && !run ? "installing" : "moving",
        ...(refunds && { refunds }),
        ...(run && { moved: { included: run.included, total: run.total } }),
        ...relanding,
        ...(out > 0 && { out }),
        ...(rows.length > 0 && { rows }),
        ...(record.preauth?.sends.length && {
          asks:
            !record.preauth.complete && !record.move?.runs.length
              ? "several"
              : rotationAsks(record, ops),
        }),
        ...automatic,
      }
    }
  }
}
