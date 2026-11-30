import { useAnalytics } from "../../../lib/analytics"
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  cancellable,
  cancelRotation,
  dismissRotation,
  fundRotation,
  noteRecovery,
  recordMoved,
  serviceStatus,
  signRotation,
  UNREAD,
  type BackupRotationRecord,
  type QueryState,
  type BackupRotationState,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { currentDevicePosture, type BackupAddChoice } from "@obsidion/passkey-web"
import type { Address } from "viem"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { reloadPage } from "../../../platform/storage/walletStorage"
import { handOffAccount, useSession } from "../../../session/session"
import { Opened, useScreenFlow } from "../../parts/useScreenFlow"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { DepositExitModal } from "../../deposit/DepositExitModal/DepositExitModal"
import { EmptyDepositError } from "@obsidion/wallet-features/deposit/depositReadErrors"
import type { StrandedToken } from "@obsidion/wallet-features/flows/deposit/strandedToken"
import {
  useSponsoredRailPending,
  useSponsoredRailReadFailed,
} from "@obsidion/wallet-features/flows/registration/useSponsoredRailPending"
import { backupAddSheetOptions } from "../../../platform/auth/backupAddOptions"
import { fundingBlock } from "@obsidion/wallet-features/flows/backupPasskey/backupAddTime"
import {
  useBackupAddRelease,
  useFundingRow,
} from "@obsidion/wallet-features/flows/backupPasskey/useBackupAddTime"
import {
  backupFailure,
  warnFailure,
  type BackupStep,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import {
  reportAddChecked,
  reportCancelled,
  reportDelayed,
  reportRecoveryEmpty,
  reportSheetOpened,
  reportStepFailed,
  type SheetFrom,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import { startBackupAdd } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import type { EntryAction } from "@obsidion/wallet-features/backupPasskey/backupPasskeyEntry"
import { useBackupEntryFacts } from "@obsidion/wallet-features/flows/backupPasskey/useBackupEntryFacts"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { upgradeStatusStore } from "@obsidion/wallet-features/flows/migration/upgradeStatus"
import type { BackupFlowDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import { useBackupRotation } from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import {
  openFundFitFlow,
  type FundFit,
} from "@obsidion/wallet-features/flows/backupPasskey/fundFitFlow"
import { useFasterWithdrawal } from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import {
  entryShows,
  pendingRecord,
  recoveryKey,
  selectAddState,
  selectBackupScreen,
  timeShows,
  type BackupActions,
  type BackupAddState,
  type BackupRead,
  type BackupScreen,
  type BackupScreenInput,
  type CancelFrom,
  type EntryInput,
  type KeysRead,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { useRotationDrive } from "@obsidion/wallet-features/flows/backupPasskey/useRotationDrive"
import { sessionAaguid } from "../useProtection"
import { AddingScreen } from "../screens/AddingScreen/AddingScreen"
import { ApproveScreen } from "../screens/ApproveScreen/ApproveScreen"
import { BlockedScreen } from "../screens/BlockedScreen/BlockedScreen"
import { DoneScreen } from "../screens/DoneScreen/DoneScreen"
import { FailedScreen } from "../screens/FailedScreen/FailedScreen"
import { FinishScreen } from "../screens/FinishScreen/FinishScreen"
import { FirstPasskeyScreen } from "../screens/FirstPasskeyScreen/FirstPasskeyScreen"
import { IntroScreen } from "../screens/IntroScreen/IntroScreen"
import { LoadingScreen } from "../screens/LoadingScreen/LoadingScreen"
import { LowBalanceScreen } from "../screens/LowBalanceScreen/LowBalanceScreen"
import { KeysScreen } from "../screens/KeysScreen/KeysScreen"
import { LeaveSheet } from "../screens/LeaveSheet/LeaveSheet"
import { PlaceScreen } from "../screens/PlaceScreen/PlaceScreen"
import { RecoveryScreen } from "../screens/RecoveryScreen/RecoveryScreen"
import { UnavailableScreen } from "../screens/UnavailableScreen/UnavailableScreen"
import { UnreadableScreen } from "../screens/UnreadableScreen/UnreadableScreen"

const sameOwner = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** How long Add waits for the faster option's first quote before the intro opens at Standard. */
const OFFER_WAIT_MS = 15_000

/** The sheets a tap of A1's Add opens when something holds the add. */
const HOLDS: ReadonlySet<BackupScreen["id"]> = new Set([
  "blocked",
  "lowBalance",
  "unavailable",
  "firstPasskey",
])

/** The steps whose passkey prompts sign for the attempt. */
const SIGNING: ReadonlySet<BackupStep> = new Set(["approve", "fund", "move"])

/** A deployment tuple's l2 token once read; null where the deployment has no such tuple. */
const l2Token = (s: QueryState<OxideEnvTuple | null>) =>
  s.status === "ready" ? s.value?.l2Token ?? null : undefined

/** The deployment's holdings once read. */
const readHoldings = (s: QueryState<DeploymentHoldings>) =>
  s.status === "ready" ? s.value : undefined

/** The add's own reads, mounted only while a new add can show; the chain's once `active`. */
function EntryReads({
  active,
  laptop,
  children,
}: {
  active: boolean
  laptop: boolean
  children: (entry: EntryInput, refresh: () => void) => ReactNode
}) {
  const session = useSession()
  const allowance = useSponsoredAllowance(session)
  const account = useStore(session.identity, (s) => s.value?.address)
  const chain = useBackupEntryFacts(session, active, {
    holdings: useOldVersionHoldings(session, session.page.demo.active()),
    upgrade: useUpgradeLock(session, account, session.page.demo.active()).state,
  })
  const registering = useSponsoredRailPending(session)
  const railFailed = useSponsoredRailReadFailed(session)
  const { page } = session
  // The entry waits for this read, so a device whose own manager cannot hold a backup sees its
  // line before any press opens the sheet.
  const device = useStore(page.userAgent)
  const reachRead = useStore(laptop ? page.phoneReach : UNREAD)
  const reach = reachRead.status === "ready" ? reachRead.value : undefined
  const signUpAaguid = useStore(session.device, sessionAaguid)
  const place = useMemo(
    () =>
      laptop && reach
        ? backupAddSheetOptions({ reach, ...(signUpAaguid && { signUpAaguid }) })
        : undefined,
    [laptop, reach, signUpAaguid],
  )
  const entry: EntryInput = {
    allowance: allowance.snapshot,
    facts: chain.facts,
    railFailed,
    ...(registering !== undefined && { registering }),
    ...(device && { device }),
    ...(place && { place }),
  }
  return children(entry, () => {
    allowance.refresh()
    chain.refresh()
  })
}

/** The Fund step's fit read, mounted while the funding waits on the user. */
function PayReads({
  deps,
  children,
}: {
  deps: BackupFlowDeps
  children: (fit: FundFit) => ReactNode
}) {
  const session = useSession()
  const flow = useScreenFlow({ deps, balances: session.balances.view }, (inputs) =>
    openFundFitFlow(inputs()),
  )
  return children(useStore(flow.state))
}

interface HostProps {
  keys: KeysRead
  /** `keys` is an earlier read while a new one is out. */
  refreshing?: boolean
  /** The L1 account the keys are installed on, once read. */
  owner?: Address
  onAction?: (action: EntryAction) => void
  /** Reads the account's keys again: after a failed read, and once an attempt ends. */
  onReadKeys: () => void
  onClose?: () => void
  /** Set to the screens' Done, for a close over a finished add to run. */
  finish?: RefObject<(() => void) | undefined>
  /** What opened the sheet, which its first screen is reported with. */
  from?: SheetFrom
}

/**
 * The backup passkey under the key list: the account's saved rotation, and the flow's
 * dependencies for it.
 */
export function BackupPasskeyHost(props: HostProps) {
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const saved = useBackupRotation(session, props.owner)
  const flow = useFlowDeps(pendingRecord(props.keys, saved), walletBuilt)
  return <BackupPasskeyScreens {...props} saved={saved} flow={flow} walletBuilt={walletBuilt} />
}

/** The flow's dependencies for the pending record, as `useFlowDeps` builds them. */
export interface FlowDeps {
  state: BackupScreenInput["deps"]
  deps?: BackupFlowDeps
  retry: () => void
}

/**
 * Renders the screen `selectBackupScreen` picks for the saved rotation, its driver and the add's
 * conditions, and runs the steps its screens tap. Closing it ends what its taps started: an add in
 * flight, and a send that has not prompted yet.
 */
export function BackupPasskeyScreens({
  keys,
  refreshing,
  owner,
  saved,
  flow,
  walletBuilt,
  onAction,
  onReadKeys,
  onClose,
  finish,
  from,
}: HostProps & { saved: BackupRotationState; flow: FlowDeps; walletBuilt: boolean }) {
  const analytics = useAnalytics()
  const session = useSession()
  const { telemetry } = session.page.platform
  const record = pendingRecord(keys, saved)
  const drive = useRotationDrive(session, record?.owner ?? "")
  const now = useStore(session.page.wallClock)
  // The move's tokens, read on the attempt's last step, which names each balance by them.
  const { chain } = session.page
  const moving =
    record?.phase === "rerooted" || record?.phase === "moved" || record?.attention === "move"
  const mainToken = useStore(moving ? chain.feeTokenBridgeTuple : UNREAD, l2Token)
  const savingsTokens = useStore(moving ? chain.holdings : UNREAD, readHoldings)?.holdings.map(
    (holding) => holding.held.l2Token,
  )
  const [laptop] = useState(() => currentDevicePosture() === "laptop")
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<BackupScreenInput["failure"]>()
  // Tagged with its attempt: a read that lands after the attempt changed opens nothing.
  const [recovering, setRecovering] = useState<{ attemptId: string; token: StrandedToken }>()
  const [emptyUnder, setEmptyUnder] = useState<string>()
  const [cancelled, setCancelled] = useState(false)
  const [start, setStart] = useState<"intro" | "place">()
  const [picked, setPicked] = useState<BackupAddChoice>()
  // Where the Cancel the question asks about was tapped.
  const [asking, setAsking] = useState<Exclude<CancelFrom, "check_passkeys">>()
  // The question goes once the step no longer offers Cancel, as when a funding lands meanwhile.
  if (asking && !(record && cancellable(record))) setAsking(undefined)
  const funding = useFundingRow(session, record)
  const addable = backupPasskeySettingsEnabled
  const release = useBackupAddRelease(
    session,
    timeShows({ addable, keys, saved, ...(start && { start }) }),
    fundingBlock(funding),
  )
  // The add's figures are for the speed the pay step opens on, so they read the same offer.
  const { offer, loading: offerLoading } = useFasterWithdrawal(session, {
    active: entryShows({ addable, keys, saved }) && start !== undefined,
    answerWithinMs: OFFER_WAIT_MS,
  })
  // A1's Add was tapped and what its reads found is not reported yet: once per tap.
  const unchecked = useRef(false)
  const reportChecked = (add: BackupAddState) => {
    if (!unchecked.current) return
    unchecked.current = false
    reportAddChecked(telemetry, add)
  }
  // What the taps found belongs to the attempt they ran on: another attempt, or none, starts clean.
  const attempt = record?.attemptId ?? null
  const [shown, setShown] = useState(attempt)
  if (shown !== attempt) {
    setShown(attempt)
    setFailure(undefined)
    setRecovering(undefined)
    setEmptyUnder(undefined)
    setStart(undefined)
    setPicked(undefined)
    setAsking(undefined)
  }
  const open = useRef<AbortController>(undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    const controller = new AbortController()
    open.current = controller
    return () => controller.abort()
  }, [])

  const run = async (
    step: BackupStep,
    action: () => Promise<unknown>,
    record?: BackupRotationRecord,
  ) => {
    setBusy(true)
    setFailure(undefined)
    const release = SIGNING.has(step) ? analytics.passkeys.holdSigningFlow("backup") : undefined
    try {
      await action()
    } catch (err) {
      if (open.current?.signal.aborted || recordMoved(err)) return
      warnFailure(step === "add" ? "add failed" : "step failed", err)
      reportStepFailed(
        telemetry,
        backupFailure(err, step, session.page.platform.passkey, record),
        record,
      )
      setFailure({ step, error: err, ...(record && { attemptId: record.attemptId }) })
    } finally {
      release?.()
      setBusy(false)
    }
  }
  /** A step over the pending record, once its dependencies are built. */
  const onRecord = (
    step: BackupStep,
    action: (deps: BackupFlowDeps, record: BackupRotationRecord) => Promise<unknown>,
  ) => {
    const { deps } = flow
    if (record && deps) void run(step, () => action(deps, record), record)
  }
  /** The add attempts this sheet made. */
  const adds = useRef(0)
  // Set once the sheet settles on its first screen.
  const opened = useRef(false)
  const onShown = (screen: BackupScreen) => {
    if (from && !opened.current) opened.current = reportSheetOpened(telemetry, from, screen.id)
    const delay = "delay" in screen ? screen.delay : undefined
    if (delay && record && session.backupFunnel)
      void reportDelayed(telemetry, session.backupFunnel, record, delay)
  }
  const driver = session.rotationDriver
  /** The tip the last funding was sent with. */
  const lastTip = useRef(0n)
  const retryRead = (read: BackupRead) => {
    if (read === "keys") onReadKeys()
    else if (read === "records") void reloadPage()
    else if (read === "deps") flow.retry()
  }
  const actions: BackupActions = {
    add: (choice) => {
      if (typeof keys !== "object" || !owner || !walletBuilt) return
      const attempt = ++adds.current
      void run("add", async () => {
        const deps = await session.backupPasskeyDeps.add({
          session,
          owner,
          attempt,
          upgrade: upgradeStatusStore,
          ...(choice && { choice }),
        })
        await startBackupAdd(deps, open.current?.signal)
        setCancelled(false)
      })
    },
    pick: setPicked,
    start: (to) => {
      if (to === "intro" && start === undefined) unchecked.current = true
      setStart(to)
    },
    approve: () =>
      onRecord("approve", async (deps, record) =>
        signRotation(deps, record, await deps.prepare(record)),
      ),
    fund: (proverTip = lastTip.current) => {
      lastTip.current = proverTip
      onRecord("fund", (deps, record) => fundRotation(deps, record, proverTip))
    },
    approveMove: () =>
      onRecord("move", (_, record) => driver.approve(record.owner, open.current?.signal)),
    retryMove: () =>
      onRecord("move", (_, record) => driver.retry(record.owner, open.current?.signal)),
    check: () => {
      setFailure(undefined)
      if (record) driver.check(record.owner)
    },
    cancel: (from = "cancel") =>
      onRecord("cancel", async (deps, record) => {
        await cancelRotation(deps, record)
        reportCancelled(telemetry, record, from)
        setCancelled(true)
      }),
    askCancel: (from = "cancel") => setAsking(from),
    recover: () =>
      onRecord("recover", async (deps, record) => {
        setEmptyUnder(undefined)
        let found: StrandedToken
        try {
          found = await deps.strandedDeposit(record)
        } catch (err) {
          // Nothing to recover is not a failure: the card says so in its own neutral line.
          if (err instanceof EmptyDepositError) {
            reportRecoveryEmpty(telemetry, record)
            return setEmptyUnder(recoveryKey(record))
          }
          throw err
        }
        setRecovering({ attemptId: record.attemptId, token: found })
      }),
    finish: () =>
      onRecord("finish", async (deps, record) => {
        await dismissRotation(deps, record)
        onReadKeys()
      }),
    dismiss: () => setFailure(undefined),
    retryRead,
    ...(onAction && { act: onAction }),
    ...(onClose && { close: onClose }),
  }
  if (finish) finish.current = actions.finish
  const input: BackupScreenInput = {
    keys,
    ...(refreshing && { keysRefreshing: true }),
    saved,
    deps: flow.state,
    ...(drive && { drive }),
    ...(mainToken && savingsTokens && { tokens: { main: mainToken, savings: savingsTokens } }),
    ...(funding && { funding }),
    ...(release === "unreadable" ? { releaseFailed: true } : release && { release }),
    ...(offer && { offer }),
    ...(offerLoading && { offerLoading: true }),
    passkey: session.page.platform.passkey,
    addable,
    laptop,
    ...(start && { start }),
    ...(picked && { picked }),
    ...(failure && { failure }),
    busy,
    ...(emptyUnder && { emptyUnder }),
    cancelled,
    now,
  }
  return (
    <>
      {walletBuilt && entryShows(input) ? (
        <EntryReads active={keys !== "unverified" && start !== undefined} laptop={laptop}>
          {(entry, refresh) => (
            <Screen
              screen={selectBackupScreen({ ...input, entry })}
              actions={{
                ...actions,
                retryRead: (read) => {
                  if (read !== "entry") return retryRead(read)
                  refresh()
                  session.backupAddRelease(undefined).refresh()
                },
                addReady: () => reportChecked(selectAddState({ ...input, entry })),
              }}
              onShown={(screen) => {
                onShown(screen)
                // A sheet that holds the add reports the tap's check as it opens. A time read that
                // failed holds it too, over an add whose own reads found it ready.
                if (screen.id === "unreadable" && screen.read === "entry")
                  reportChecked({ kind: "unreadable" })
                else if (HOLDS.has(screen.id)) reportChecked(selectAddState({ ...input, entry }))
              }}
            />
          )}
        </EntryReads>
      ) : record?.phase === "published" && flow.deps ? (
        <PayReads deps={flow.deps}>
          {(fit) => (
            <Screen
              screen={selectBackupScreen({ ...input, fit })}
              actions={actions}
              onShown={onShown}
            />
          )}
        </PayReads>
      ) : (
        <Screen screen={selectBackupScreen(input)} actions={actions} onShown={onShown} />
      )}
      {recovering && recovering.attemptId === record?.attemptId && (
        <DepositExitModal
          record={recovering.token.record}
          reason="stranded"
          canSweep={false}
          stranded={recovering.token}
          onRecovered={(hash) =>
            onRecord("recover", (deps, pending) => noteRecovery(deps, pending, hash))
          }
          onClose={() => setRecovering(undefined)}
        />
      )}
      {asking && (
        <LeaveSheet
          kind="cancel"
          phase={record?.phase}
          onStay={() => setAsking(undefined)}
          onConfirm={() => {
            setAsking(undefined)
            actions.cancel(asking)
          }}
        />
      )}
    </>
  )
}

/**
 * The flow's dependencies for the pending record's account, built from the record and the session,
 * so its screens stand whether or not the key list was read.
 */
function useFlowDeps(record: BackupRotationRecord | null, walletBuilt: boolean): FlowDeps {
  const session = useSession()
  const [built, setBuilt] = useState<{ owner: string; flow: BackupFlowDeps }>()
  const [failed, setFailed] = useState(false)
  const [runs, setRuns] = useState(0)
  // A wallet that rebuilds goes unbuilt first: dependencies over the old one are dropped.
  if (!walletBuilt && built) setBuilt(undefined)
  const current = record && walletBuilt && built && sameOwner(built.owner, record.owner)
  // Every write of the record builds again after a failed build, as the chain may have answered.
  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    if (!record || !walletBuilt || current) return
    let stale = false
    setFailed(false)
    // In the record's casing, which the flow keeps.
    const owner = record.owner
    session.backupPasskeyDeps
      .flow({
        session,
        owner: owner as Address,
        switchAccount: (account) => handOffAccount(session, account),
      })
      .then(
        (flow) => {
          if (!stale) setBuilt({ owner, flow })
        },
        (err: unknown) => {
          warnFailure("dependencies failed", err)
          if (!stale) setFailed(true)
        },
      )
    return () => {
      stale = true
    }
  }, [record, walletBuilt, current, runs, session])
  return {
    state: !walletBuilt ? "none" : current ? "ready" : failed ? "failed" : "building",
    ...(current && { deps: built.flow }),
    retry: () => setRuns((n) => n + 1),
  }
}

function Screen({
  screen,
  actions,
  onShown,
}: {
  screen: BackupScreen
  actions: BackupActions
  onShown: (screen: BackupScreen) => void
}) {
  const delay = "delay" in screen ? screen.delay : undefined
  return (
    <>
      <Opened key={`${screen.id}:${delay ?? ""}`} fire={() => onShown(screen)} />
      <ScreenOf screen={screen} actions={actions} />
    </>
  )
}

function ScreenOf({ screen, actions }: { screen: BackupScreen; actions: BackupActions }) {
  switch (screen.id) {
    case "loading":
      return <LoadingScreen screen={screen} actions={actions} />
    case "keys":
      return <KeysScreen screen={screen} actions={actions} />
    case "intro":
      return <IntroScreen screen={screen} actions={actions} />
    case "place":
      return <PlaceScreen screen={screen} actions={actions} />
    case "blocked":
      return <BlockedScreen screen={screen} actions={actions} />
    case "lowBalance":
      return <LowBalanceScreen screen={screen} actions={actions} />
    case "unavailable":
      return <UnavailableScreen screen={screen} actions={actions} />
    case "unreadable":
      return <UnreadableScreen screen={screen} actions={actions} />
    case "firstPasskey":
      return <FirstPasskeyScreen screen={screen} actions={actions} />
    case "approve":
      return <ApproveScreen screen={screen} actions={actions} />
    case "adding":
      return <AddingScreen screen={screen} actions={actions} />
    case "finish":
      return <FinishScreen screen={screen} actions={actions} />
    case "done":
      return <DoneScreen screen={screen} actions={actions} />
    case "failed":
      return <FailedScreen screen={screen} actions={actions} />
    case "recovery":
      return <RecoveryScreen screen={screen} actions={actions} />
  }
}
