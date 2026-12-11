/*
 * Screen ids follow the Passkeys redesign's frames (Figma, Web Wallet, Settings > Passkeys): A1-A7
 * the add, B1-B4 why it can't start, C1-C8 its errors.
 */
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
  type CancelledApproval,
  holdsCancelledKey,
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

/** A passkey on the account, as the key list read it. */
export interface BackupKey {
  pubkeyHex: string
  role: "sign-up" | "backup" | "unknown"
  /** The key signing this session. */
  signsHere: boolean
  /** The user's name for it. */
  name?: string
  /** Its passkey manager, where this browser recorded one. */
  provider?: string
}

/** The account's keys; undefined while the read is out, `unverified` before registration. */
export type KeysRead =
  | undefined
  | "unreadable"
  | "unverified"
  | { keys: readonly BackupKey[]; count: number }

/** What the add's conditions are read from. */
export interface EntryInput {
  allowance: AllowanceSnapshot
  facts: "checking" | "unreadable" | EntryFacts
  railFailed: boolean
  /** The sign-up registration is still reaching the rollup; undefined until read. */
  registering?: boolean
  /** The browser's user agent, once read. */
  device?: BackupDevice
  /** The picker's options on a laptop, once the phone probe settled. */
  place?: BackupAddOptions
}

/** The front's passkey reads the screen takes: a failure's classification, and a manager's name. */
export type BackupScreenPasskey = FailurePasskey & Pick<PasskeyPolicy, "providerName">

export interface BackupScreenInput {
  keys: KeysRead
  /** `keys` is an earlier read while the sheet's own read is out. */
  keysRefreshing?: boolean
  saved: BackupRotationState
  /** The pending record's flow dependencies; `none` without a wallet to build them over. */
  deps: "none" | "building" | "ready" | "failed"
  /** The driver's lane for the record's account. */
  drive?: RotationDrive
  /** Read only while a new add can show; see `entryShows`. */
  entry?: EntryInput
  /** Whether one transfer funds the add; read only while the funding waits on the user. */
  fit?: FundFit
  /** The l2 tokens the move sends, once read. */
  tokens?: MoveTokens
  /** The session's Operations, which hold each move send's tries: the record reads with them. */
  operations: RecordSet<OperationRecord>
  /** The attempt's funding as the withdrawal tracker has it, once sent. */
  funding?: BackupFundingRow
  /** When the funding is released; read only while a screen shows the add's time. */
  release?: BackupAddRelease
  /** The release read for a new add failed, so the add's time can't show. */
  releaseFailed?: true
  /**
   * The faster option, read once Add is tapped: the intro's figures are for the speed the pay step
   * opens on.
   */
  offer?: FasterWithdrawal
  /** The offer has yet to answer, so the intro's figures may still change. */
  offerLoading?: true
  laptop: boolean
  /** How far into the start screens the user went. */
  start?: "intro" | "place"
  picked?: BackupAddChoice
  /** The last tapped step's failure; one for an attempt shows only over that attempt. */
  failure?: { step: BackupStep; error: unknown; attemptId?: string }
  /** The front's passkey reads a step's failure is classified by, and a saved backup named. */
  passkey: BackupScreenPasskey
  /** A tapped step is running. */
  busy: boolean
  /** The recovery the deposit address was last found empty under; see `recoveryKey`. */
  emptyUnder?: string
  /** The user dropped an attempt since the sheet opened. */
  cancelled: boolean
  /** The backup keys of adds this device cancelled after approving them. */
  cancelledApprovals?: readonly CancelledApproval[]
  /** Wall time, epoch ms. */
  now: number
}

/** Where an attempt is within its tracker step, `BackupProgress.step`. */
export type BackupStage =
  | "sign"
  | "publish"
  | "pay"
  | "landing"
  | "funded"
  | "final"
  | "installing"
  | "moving"

/** Main Account's l2 token, and the share token of each holding the deployment has. */
export interface MoveTokens {
  main: string
  savings: readonly string[]
}

/**
 * Where a row of the move stands. `sending`: its prompt or proof is out. `next`: its send is the
 * one the move makes next. `confirming`: sent, and no checkpoint holds it yet.
 */
export type MoveRowState = "done" | "sending" | "next" | "confirming" | "todo"

/**
 * One thing step 4 does: the paylinks it takes back, then each balance it moves. `funds` stands
 * for the balances before they are planned, `other` for a token that is neither Main's nor Savings'.
 */
export type BackupMoveRow =
  | { kind: "links"; count: number; state: MoveRowState }
  | { kind: "funds" | "main" | "savings" | "other"; state: MoveRowState }

export interface BackupProgress {
  /**
   * The tracker's current row of four: 1 saves the backup, 2 approves it and pays, its one prompt
   * also authorizing the move, 3 waits on the network, and 4 moves the funds. Row 1 is done before an
   * attempt has progress.
   */
  step: 2 | 3 | 4
  stage: BackupStage
  /** Open paylinks taken back, while one has yet to land. */
  refunds?: { landed: number; total: number }
  /** The latest move run: chunks in over chunks planned. */
  moved?: { included: number; total: number }
  /** A reorg dropped the sweep; the relayer's re-sweep has yet to settle. */
  relanding?: true
  /** Chunks of that run approved and sent that no block holds yet. */
  out?: number
  /** Step 4 as rows, once the tokens are read and it has paylinks or a balance to show. */
  rows?: readonly BackupMoveRow[]
  /** The pay's approval also authorized every move it planned, which goes on with no prompt. */
  automatic?: true
  /**
   * Where the pay's approval covers any of the move: the sends still to approve, which it does not
   * cover. `several` while a plan the approval covers only in part has no run yet.
   */
  asks?: number | "several"
}

/** Why a step is slower than it should be (C6); `late` is past the time the add quoted. */
export type BackupDelay = "route" | "uses" | "late"

/** The funding's figures, priced without a tip; a speed's tip is priced on `plan` over them. */
export interface BackupPayFacts extends BackupFundingQuote {
  plan: BackupRotationPlan
  fit?: FundFit
  /** The add's wait at either speed, once the release is read. */
  eta?: BackupEtas
  /** The two-key account the funds move to. */
  address: string
  /** Prompts now, then one per paylink taken back and per part of the balance moved. */
  approvals: number
  refunds: number
  moves: number
}

/** Whether a new add can start, and what holds it. */
export type BackupAddState =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "unreadable" }
  | { kind: "ready"; links: number }
  /** `block`: the first unmet of `blocks`, every condition. */
  | {
      kind: "blocked"
      screen: "blocked" | "unavailable" | "firstPasskey"
      block: OpenEntryBlock
      blocks: readonly EntryBlock[]
    }

/** The read a `unreadable` screen retries. */
export type BackupRead = "keys" | "records" | "deps" | "entry"

/** Where the new backup was saved, as far as its creation said. */
export type BackupSaved = { securityKey: true } | { manager: string }

/** The intro's cost: the funding, and the fixed part of its fee. */
export interface IntroCost {
  funding: BackupFundingSplit
  fixed: bigint
}

/** The add's whole wait on the network from paying, in seconds, at either speed. */
export interface BackupEtas {
  standard: number
  tipped: number
}

/** What is left of a paid add's wait, as estimated from its funding's progress. */
export interface BackupTiming {
  leftMs: number
}

/** What the attempt's tracker screens share. */
export interface Tracked {
  progress: BackupProgress
  /** The approving passkey's name, where it has one. */
  approver?: string
  /** The approving passkey's manager, where this browser recorded one. */
  approverManager?: string
  /** The backup was saved moments ago, in this sitting. */
  savedJustNow?: true
  savedIn?: BackupSaved
  /** What the add charged, once a funding went out. */
  paid?: BackupFundingSplit
  /** How long ago the driver last read the chain for the attempt in full. */
  checkedAgoMs?: number
  busy: boolean
  /** The driver has yet to answer for the record as it stands. */
  checking: boolean
  canCancel: boolean
  failure?: BackupFailure
}

export type BackupScreen =
  /**
   * A read is out; `rotation` once a pending record waits on its dependencies. `cancelled` as on
   * the key list, which waits on the read.
   */
  | { id: "loading"; rotation: boolean; cancelled?: boolean }
  /** A1: the key list and its add. */
  | {
      id: "keys"
      keys: readonly BackupKey[]
      /** How many keys the chain lists, rows that did not decode included. */
      count: number
      add: BackupAddState
      place?: BackupAddOptions
      device?: BackupDevice
      busy: boolean
      cancelled: boolean
      /** The user tapped add while its reads were still out; the intro opens once they land. */
      starting?: true
    }
  /**
   * A2: before the add starts, its cost and wait at the speed the pay step opens on. `picker` when
   * A3 follows; without it Continue starts the add.
   */
  | {
      id: "intro"
      links: number
      cost?: IntroCost
      /** In seconds. */
      eta: number
      picker: boolean
      device?: BackupDevice
      busy: boolean
    }
  /** A3: where the backup lives; `opened` is the option it opened on. */
  | {
      id: "place"
      place: BackupAddOptions
      opened: BackupAddChoice
      device?: BackupDevice
      busy: boolean
    }
  /** B1: what holds the add. */
  | { id: "blocked"; blocks: readonly EntryBlock[] }
  /** B1 when a short balance is all that holds the add: the funding it needs, and the balance. */
  | { id: "lowBalance"; need: bigint; have: bigint }
  /** B2: entered from A1, or raised over the step a missing route stopped. */
  | { id: "unavailable"; under?: BackupScreen; failure?: BackupFailure }
  /** B3: a read failed. `cancelled` as on the key list, which the read stopped. */
  | { id: "unreadable"; read: BackupRead; cancelled?: boolean }
  /** B4: entered from A1, or raised over the step only the first passkey can sign. */
  | {
      id: "firstPasskey"
      keys: readonly BackupKey[]
      under?: BackupScreen
      failure?: BackupFailure
    }
  /**
   * A4, the pay step and C3. `pay` once the driver waits for the funding, and while a funding's
   * prompt or proof is out, which `sending` marks.
   */
  | ({ id: "approve"; pay?: BackupPayFacts; sending?: true; sipa?: string } & Tracked)
  /** A5 and C6. `timing` while the add waits on the chain after paying. */
  | ({
      id: "adding"
      timing?: BackupTiming
      delay?: BackupDelay
    } & Tracked)
  /** A6 and C7. `paused` when part of the balance could not move. */
  | ({
      id: "finish"
      /** What the user's tap does next. */
      ask?: "approve" | "retry"
      /** The driver runs a step the user tapped. */
      approving: boolean
      declined: boolean
      paused: boolean
      linkExpiring: boolean
      delay?: BackupDelay
    } & Tracked)
  /** A7: the backup is added. `unlisted` while the key read predates it. */
  | {
      id: "done"
      keys: readonly BackupKey[]
      unlisted?: { savedIn?: BackupSaved }
      paid?: BackupFundingSplit
      failure?: BackupFailure
      /** As `BackupProgress.relanding`. */
      relanding?: true
    }
  /** Funding held at the deposit address, on its way back, or back. */
  | {
      id: "recovery"
      state: RecoveryState
      /** Funding that landed after the backup was added. */
      extra: boolean
      damaged: boolean
      /** What reached the deposit address. */
      deposited?: bigint
      sipa?: string
      recoveryTx?: Hex
      startedAt: number
      /** The address held nothing when the user last asked to recover it. */
      empty: boolean
      busy: boolean
      failure?: BackupFailure
    }
  /** C1, C2, C4, C5 and C8: over the screen it stopped, or the record's own state. */
  | {
      id: "failed"
      failure: BackupFailure
      under?: BackupScreen
      canCancel: boolean
      busy: boolean
      checking: boolean
      /** A recheck or a tap that failed on this sheet. */
      inline?: BackupFailure
    }

export type BackupScreenId = BackupScreen["id"]

/** The screens a saved rotation shows. */
export type RotationScreen = Extract<
  BackupScreen,
  { id: "approve" | "adding" | "finish" | "done" | "recovery" | "failed" }
>

/** Where a dropped attempt was dropped from: its Cancel, a failure sheet, or checking the keys. */
export type CancelFrom = "cancel" | "failure_sheet" | "check_passkeys"

/** What a screen's taps do; the host runs each and keeps its failure. */
export interface BackupActions {
  /** Creates the backup passkey where `choice` says, and saves the attempt. */
  add(choice?: BackupAddChoice): void
  pick(choice: BackupAddChoice): void
  /** Moves through the start screens; undefined is the key list. */
  start(to?: "intro" | "place"): void
  approve(): void
  /**
   * Sends the funding with the chosen speed's tip inside it; without one, the last send's, which a
   * failure's retry repeats.
   */
  fund(proverTip?: bigint): void
  approveMove(): void
  retryMove(): void
  /** Asks the driver about the record again now. */
  check(): void
  /** Drops the saved attempt; `from` is where, `cancel` by default. */
  cancel(from?: CancelFrom): void
  /** A Cancel button's: asks before `cancel` drops the saved attempt. */
  askCancel(from?: Exclude<CancelFrom, "check_passkeys">): void
  recover(): void
  /** Ends a finished attempt and reads the keys again. */
  finish(): void
  /** Clears the failure shown, back to the screen under it. */
  dismiss(): void
  retryRead(read: BackupRead): void
  /** Opens what clears an entry block. */
  act?(action: EntryAction): void
  /** Leaves the sheet as its close button does: the add goes on without it. */
  close?(): void
  /** Before you start's Continue: the tap's reads found the add ready. */
  addReady?(): void
}

export interface BackupScreenProps<Id extends BackupScreenId> {
  screen: Extract<BackupScreen, { id: Id }>
  actions: BackupActions
}

/** The sponsored sends the whole flow takes besides the refunds and moves: the publish and the funding. */
const FIXED_USES = 2

/** Stands in for the chain facts on an account not registered yet: that condition is named first. */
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

/** What the user calls a passkey: their name for it, else its manager. */
export const keyName = (key?: Pick<BackupKey, "name" | "provider">): string | undefined =>
  key?.name || key?.provider

/**
 * Whether a new add can show: the account has one key or is not registered yet, and the saved
 * records read none. The add's own reads run only then.
 */
export const entryShows = ({ keys, saved }: Pick<BackupScreenInput, "keys" | "saved">): boolean =>
  (keys === "unverified" || (typeof keys === "object" && keys.count === 1)) && saved === null

/** The phases whose screens show the add's time: the pay step and the wait after paying. */
const TIMED: ReadonlySet<BackupRotationPhase> = new Set<BackupRotationPhase>([
  "published",
  "funded",
  "swept",
  "installed",
])

/**
 * Whether the add's time is read: once Add is tapped, ahead of the start screen that shows it, and
 * on the pay step or the wait after paying.
 */
export const timeShows = (input: Pick<BackupScreenInput, "keys" | "saved" | "start">): boolean => {
  const record = pendingRecord(input.keys, input.saved)
  if (!record) return entryShows(input) && input.start !== undefined
  return record.phase === "attention" ? record.attention === "route" : TIMED.has(record.phase)
}

/** What the user last found the deposit address empty under: the attempt and its recovery. */
export const recoveryKey = (record: BackupRotationRecord): string =>
  `${record.attemptId}:${record.recovery?.txHash ?? "held"}`

/** A finished record the user left, kept only while its sweep is re-read: no screen shows it. */
const dismissed = (saved: BackupRotationState): boolean =>
  typeof saved === "object" && saved !== null && saved.phase === "done" && saved.dismissed === true

/** The saved record to act on: none while the key read is out, so another account's never is. */
export const pendingRecord = (
  keys: KeysRead,
  saved: BackupRotationState,
): BackupRotationRecord | null =>
  keys !== undefined && saved !== null && typeof saved === "object" && !dismissed(saved)
    ? saved
    : null

/** What A1's Add found once its reads landed, which the tap's check is reported with. */
export const selectAddState = (input: BackupScreenInput): BackupAddState =>
  input.keys === undefined || input.keys === "unreadable"
    ? { kind: "none" }
    : addState(input, input.keys)

/** The screen for what the wallet holds, the driver answered and the user did, with its props. */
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
  const failure = overtaken(backupFailure(input.failure.error, "add", input.passkey), input)
  return raise(screen, failure, rowsOf(keys), {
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
  // The intro opens on its figures as the pay step will show them, never on placeholders.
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

/** B1, or its balance sheet when a short balance is all that holds the add. */
export function blockedScreen(blocks: readonly EntryBlock[]): BackupScreen {
  const open = blocks.filter((block): block is OpenEntryBlock => !block.done)
  const only = open.length === 1 ? open[0] : undefined
  return only?.id === "balance"
    ? { id: "lowBalance", need: only.need, have: only.have }
    : { id: "blocked", blocks }
}

/**
 * The tip the pay step opens on: the offer's, where it is worth it and one transfer funds the add
 * with it; none for Standard. The pay step decides the same way from its own reads.
 */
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
  // An account not registered yet has no rail to read: its own line names that first.
  const facts = verified ? input.entry.facts : UNREGISTERED_FACTS
  if (allowance.status === "unavailable" || facts === "unreadable" || (verified && railFailed))
    return { kind: "unreadable" }
  // A new add starts from this open's key count, never an earlier one.
  if (
    input.keysRefreshing ||
    allowance.status !== "ready" ||
    facts === "checking" ||
    !device ||
    (verified && registering === undefined)
  )
    return { kind: "checking" }
  // On a one-key account the installed key is the sign-up passkey, so the session is root when its
  // key is the one installed; an unregistered account has that key alone.
  const sessionIsRoot = !verified || keys.keys.some((key) => key.signsHere)
  const blocks = entryBlocks({
    ...facts,
    sessionIsRoot,
    verified,
    registering: registering === true,
    // An account with no subscription yet can start: the publish, its first batch, subscribes.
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
  // Only a ready laptop entry waits on the phone probe; a blocked one keeps its reason.
  if (input.laptop && !input.entry.place) return { kind: "checking" }
  return { kind: "ready", links: facts.links }
}

/** The picker's options with the user's choice, or the one it opens on. */
function placeOf({ entry, picked }: BackupScreenInput): BackupAddOptions | undefined {
  const sheet = entry?.place
  const option =
    sheet && (sheet.options.find((o) => o.id === (picked ?? sheet.selected)) ?? sheet.options[0])
  return sheet && option && { ...sheet, selected: option.id }
}

type Context = Pick<Tracked, "busy" | "checking" | "canCancel">

/** How long after saving the approval still calls the backup saved just now. */
const SAVED_JUST_NOW_MS = 2 * 60_000

/** What a saved record's screen reads besides the record and the driver; without `now`, no time. */
type RecordInput = Pick<
  BackupScreenInput,
  "keys" | "tokens" | "release" | "funding" | "fit" | "emptyUnder" | "busy" | "cancelledApprovals"
> &
  Partial<Pick<BackupScreenInput, "passkey">> & { now?: number; ops: OperationIndex }

/** What the driver answered for this attempt; an answer for another attempt is not shown. */
type Answer = {
  wait?: FlowWait
  /** The driver answered for the attempt since the page loaded. */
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
    // Only once the driver answers `declined`: an earlier chunk in flight comes first.
    declined: moveDeclined(record) && resume?.wait === "declined",
    ...(drive?.checkedAt !== undefined && { checkedAt: drive.checkedAt }),
  }
}

/**
 * The saved add's screen as its sheet reads it before any tap; none without one, dismissed, or
 * while the Operations its sends join have yet to load.
 */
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

/**
 * Settings' Passkeys badge: `finishSetup` while the saved add's sheet, read before any tap, opens on
 * its tracker (Approve or Pay, the network, or the last approval), else `pending` for any saved add
 * but a finished one the user left.
 */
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

/**
 * The prompts step 4 still asks for. Paylinks are taken back before the move, whose parts are
 * counted only once it is planned.
 */
export function promptsLeft({ refunds, moved, out = 0, asks }: BackupProgress): number | "several" {
  if (asks !== undefined) return asks
  if (refunds) return "several"
  return moved ? moved.total - moved.included - out : 1
}

/** Which line counts `left` prompts: `none` once the last one is out. */
export function promptsLine(left: number | "several"): "none" | "one" | "count" | "several" {
  if (left === "several") return "several"
  return left > 1 ? "count" : left === 1 ? "one" : "none"
}

/** Whether the step offers Close, as what it waits on goes on without the sheet. */
export function offersClose(screen: BackupScreen): boolean {
  if (screen.id === "adding") return true
  if (screen.id !== "finish") return false
  if (screen.delay && !screen.ask) return true
  if (screen.ask || screen.approving || screen.declined || screen.paused || screen.failure)
    return false
  const left = promptsLeft(screen.progress)
  // A paylink waiting to expire can take long, so that wait keeps Close.
  return screen.linkExpiring || (left !== "several" && left <= 0)
}

/**
 * How the Passkeys sheet closes over the saved add. On the add's tracker a click outside does
 * nothing (`holds`), and the close button asks first (`asks`) unless the step offers Close. Over
 * a finished add, or a finished recovery, closing runs Done first (`finishes`), so the next open
 * does not show it again.
 */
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
  // Without a wallet neither the flow nor the key read runs; the key read's sheet has the retry.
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
  const read: BackupFailure | undefined =
    input.failure?.attemptId === record.attemptId
      ? backupFailure(input.failure.error, input.failure.step, input.passkey, spent)
      : answer.declined
      ? { kind: "declined", step: "move", charged: spent, leftover: false }
      : resume?.error !== undefined
      ? backupFailure(resume.error, "resume", input.passkey, spent)
      : undefined
  if (!read) return screen
  const failure = overtaken(read, input)
  if (screen.id === "failed") return { ...screen, inline: failure }
  // A recovery or a finished attempt has no step to raise a sheet over.
  if (screen.id === "recovery" || screen.id === "done" || failureScreen(failure) === "inline")
    return { ...screen, failure }
  return raise(screen, failure, rowsOf(input.keys), context)
}

/**
 * A failure with a sheet of its own, over the screen it stopped. The start screens have no line of
 * their own, so a failure that would sit on its step gets the sheet there. One the screen already
 * says, such as the entry's unfinished upgrade, shows that screen alone.
 */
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
    // The clock is floored to its tick, so a check within the tick reads as now.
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
    failure: overtaken(stateFailure(kind, charged(record, ops)), input),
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
      // Once paid, a sweep that would not run is a delay the chain lifts; before, a wait to retry.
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

/**
 * A paid add's time left, by its funding's progress and the release read for it; delayed once well
 * past the time it quoted. A sheet reopened long after paying waits for the driver's first answer:
 * the chain may have moved on meanwhile.
 */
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

/** The funding carries a prover tip: its release is the faster one. */
const tipped = (plan?: BackupRotationPlan) => BigInt(plan?.proverTip ?? 0) > 0n

/**
 * A send's wait at either speed, from the release read for it; none until read. An earlier funding's
 * row has no say: it may have failed, or carry the tip of a speed no longer chosen.
 */
function addEtas({ release, now }: Pick<RecordInput, "release" | "now">): BackupEtas | undefined {
  if (!release || now === undefined) return undefined
  // Without a row there is always a wait to quote.
  const at = (tipped: boolean) => backupAddEta(undefined, undefined, release, now, { tipped })!
  return { standard: at(false).seconds, tipped: at(true).seconds }
}

const hexKey = (hex: string) => hex.toLowerCase().replace(/^0x/, "")

/**
 * A change of the account that is an add this device cancelled running after all: the keys read
 * list its key. The sheet then says the backup was added, not that another device changed it.
 */
function overtaken(
  failure: BackupFailure,
  input: Pick<BackupScreenInput, "keys" | "cancelledApprovals">,
): BackupFailure {
  const listed = rowsOf(input.keys).map((key) => key.pubkeyHex)
  return failure.kind === "changed" && holdsCancelledKey(input.cancelledApprovals ?? [], listed)
    ? { ...failure, kind: "added-after-all" }
    : failure
}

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

/** A move send as the screen reads it: its state joined to its latest try's Operation. */
type Send = { state: MoveSendState; effect?: "reverted" }

const joined = (send: MoveSend & { skipped?: true }, ops: OperationIndex): Send => ({
  state: moveSendState(send, ops),
  ...(send.effect && { effect: send.effect }),
})

/** A send the move waits on before it makes another. */
const sendOpen = (send: Send) =>
  send.state === "claimed" ||
  send.state === "submitted" ||
  (send.state === "included" && send.effect === "reverted")

/** The send the move makes next: none while one is open. */
const nextSend = (sends: readonly Send[]) =>
  sends.some(sendOpen) ? undefined : sends.find((send) => send.state === "planned")

/** A row's state from its own sends, `next` being the move's next send. */
function rowState(own: readonly Send[], next: Send | undefined): MoveRowState {
  if (own.every((send) => send.state === "mined")) return "done"
  if (own.some((send) => send.state === "claimed")) return "sending"
  if (next && own.includes(next)) return "next"
  // An inclusion that reverted is read again like any other.
  return own.some((send) => send.state === "submitted" || send.state === "included")
    ? "confirming"
    : "todo"
}

const BALANCES = ["main", "savings", "other"] as const

/**
 * Step 4 as rows: the paylinks taken back, then the latest run's balances, each from its own
 * chunks. Before a run is planned one row stands for the balances. A link spent another way was
 * not taken back and is not counted.
 */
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

/** The record's place on the tracker, at `phase`: its own, or the one a parked record left. */
function progressAt(
  record: BackupRotationRecord,
  phase: TrackedPhase,
  ops: OperationIndex,
  tokens?: MoveTokens,
): BackupProgress {
  const relanding = sweepGone(record) ? { relanding: true as const } : {}
  // A closed further prompt leaves part of the move to approve later, so only a whole plan says so.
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
