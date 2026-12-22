import { WalletError } from "@obsidion/core/errors"
import { useAnalytics } from "../../../lib/analytics"
import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  cancellable,
  fundingInFlight,
  operationIndex,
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
  type Service,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { currentDevicePosture, type BackupAddChoice } from "@obsidion/passkey-web"
import type { Address } from "viem"
import { reloadPage } from "../../../platform/storage/pageExit"
import { useSession } from "../../../session/session"
import { Opened, useScreenFlow } from "../../parts/useScreenFlow"
import { useSponsoredAllowance } from "@obsidion/wallet-features/flows/allowance/useSponsoredAllowance"
import { DepositExitModal } from "../../deposit/DepositExitModal/DepositExitModal"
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
  charged,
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
import type { BackupRotationWork } from "@obsidion/wallet-features/flows/backupPasskey/backupRotationTask"
import {
  useRotationDeps,
  useRotationDrive,
} from "@obsidion/wallet-features/flows/backupPasskey/useRotationDrive"
import { openScreenAttempt } from "@obsidion/wallet-features/flows/identity/screenAttempt"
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

const OFFER_WAIT_MS = 15_000

const HOLDS: ReadonlySet<BackupScreen["id"]> = new Set([
  "blocked",
  "lowBalance",
  "unavailable",
  "firstPasskey",
])

const SIGNING: ReadonlySet<BackupStep> = new Set(["approve", "fund", "move"])

const l2Token = (s: QueryState<OxideEnvTuple | null>) =>
  s.status === "ready" ? s.value?.l2Token ?? null : undefined

const readHoldings = (s: QueryState<DeploymentHoldings>) =>
  s.status === "ready" ? s.value : undefined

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

function PayReads({
  deps,
  children,
}: {
  deps: Service<BackupFlowDeps>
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
  refreshing?: boolean
  owner?: Address
  onAction?: (action: EntryAction) => void
  onReadKeys: () => void
  onClose?: () => void
  finish?: RefObject<(() => void) | undefined>
  from?: SheetFrom
}

export function BackupPasskeyHost(props: HostProps) {
  const session = useSession()
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const saved = useBackupRotation(session, props.owner)
  const deps = useRotationDeps(session.backupRotation, pendingRecord(props.keys, saved)?.owner)
  const flow: FlowDeps = {
    state: !walletBuilt ? "none" : deps.status === "loading" ? "building" : deps.status,
    retry: deps.retry,
  }
  return <BackupPasskeyScreens {...props} saved={saved} flow={flow} walletBuilt={walletBuilt} />
}

export interface FlowDeps {
  state: BackupScreenInput["deps"]
  retry: () => void
}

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
  const work = session.backupRotation
  const drive = useRotationDrive(work, record?.owner ?? "")
  const now = useStore(session.page.wallClock)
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
  const [recovering, setRecovering] = useState<{ attemptId: string; token: StrandedToken }>()
  const [emptyUnder, setEmptyUnder] = useState<string>()
  const [cancelled, setCancelled] = useState(false)
  const [start, setStart] = useState<"intro" | "place">()
  const [picked, setPicked] = useState<BackupAddChoice>()
  const [asking, setAsking] = useState<Exclude<CancelFrom, "check_passkeys">>()
  const funding = useFundingRow(session, record)
  const operations = useStore(session.operations.view)
  const ops = operationIndex(operations.records)
  if (asking && !(record && cancellable(record, fundingInFlight(record, ops)))) setAsking(undefined)
  const release = useBackupAddRelease(
    session,
    timeShows({ keys, saved, ...(start && { start }) }),
    fundingBlock(funding),
  )
  const { offer, loading: offerLoading } = useFasterWithdrawal(session, {
    active: entryShows({ keys, saved }) && start !== undefined,
    answerWithinMs: OFFER_WAIT_MS,
  })
  const unchecked = useRef(false)
  const reportChecked = (add: BackupAddState) => {
    if (!unchecked.current) return
    unchecked.current = false
    reportAddChecked(telemetry, add)
  }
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
  const command = useScreenFlow({}, (latest) => openScreenAttempt(latest))

  const run = async (
    step: BackupStep,
    action: (signal: AbortSignal) => Promise<unknown>,
    record?: BackupRotationRecord,
  ) => {
    const signal = command.begin()
    setBusy(true)
    setFailure(undefined)
    const release = SIGNING.has(step) ? analytics.passkeys.holdSigningFlow("backup") : undefined
    try {
      await action(signal)
    } catch (err) {
      if (signal.aborted || recordMoved(err)) return
      warnFailure(step === "add" ? "add failed" : "step failed", err)
      reportStepFailed(
        telemetry,
        backupFailure(err, step, session.page.platform.passkey, charged(record, ops)),
        record,
      )
      setFailure({ step, error: err, ...(record && { attemptId: record.attemptId }) })
    } finally {
      release?.()
      setBusy(false)
    }
  }
  const onRecord = (
    step: BackupStep,
    action: (deps: BackupFlowDeps, record: BackupRotationRecord) => Promise<unknown>,
  ) => {
    if (record && work)
      void run(
        step,
        async (signal) => action(await work.deps(record.owner).ready(signal), record),
        record,
      )
  }
  const onMove = (
    move: (work: BackupRotationWork, owner: string, signal: AbortSignal) => Promise<unknown>,
  ) => {
    if (record && work) void run("move", (signal) => move(work, record.owner, signal), record)
  }
  const adds = useRef(0)
  const opened = useRef(false)
  const onShown = (screen: BackupScreen) => {
    if (from && !opened.current) opened.current = reportSheetOpened(telemetry, from, screen.id)
    const delay = "delay" in screen ? screen.delay : undefined
    if (delay && record && session.backupFunnel)
      void reportDelayed(telemetry, session.backupFunnel, record, delay)
  }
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
      void run("add", async (signal) => {
        const deps = await session.backupPasskeyDeps.add({
          session,
          owner,
          attempt,
          upgrade: upgradeStatusStore,
          ...(choice && { choice }),
        })
        await startBackupAdd(deps, signal)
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
    approveMove: () => onMove((work, owner, signal) => work.approve(owner, signal)),
    retryMove: () => onMove((work, owner, signal) => work.retry(owner, signal)),
    check: () => {
      setFailure(undefined)
      if (record) work?.check(record.owner)
    },
    cancel: (from = "cancel") =>
      onRecord("cancel", async (deps, record) => {
        await cancelRotation(deps, record)
        reportCancelled(telemetry, record, from, ops)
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
          if (err instanceof WalletError && err.code === "recovery.depositEmpty") {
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
    operations,
    ...(funding && { funding }),
    ...(release === "unreadable" ? { releaseFailed: true } : release && { release }),
    ...(offer && { offer }),
    ...(offerLoading && { offerLoading: true }),
    passkey: session.page.platform.passkey,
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
                if (screen.id === "unreadable" && screen.read === "entry")
                  reportChecked({ kind: "unreadable" })
                else if (HOLDS.has(screen.id)) reportChecked(selectAddState({ ...input, entry }))
              }}
            />
          )}
        </EntryReads>
      ) : record?.phase === "published" && work && flow.state === "ready" ? (
        <PayReads deps={work.deps(record.owner)}>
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
