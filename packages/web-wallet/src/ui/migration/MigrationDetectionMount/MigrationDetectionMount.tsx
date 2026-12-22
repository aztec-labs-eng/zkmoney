import { WalletError } from "@obsidion/core/errors"
import {
  upgradeApprovals,
  type MigrationQueueJob,
} from "@obsidion/wallet-features/flows/migration/runMigrationQueue"
import {
  backgroundSend,
  runGatedMigrationQueue,
} from "@obsidion/wallet-features/flows/migration/gatedMigration"
import { sinceLoad } from "../../../platform/wallClock"
import { Modal } from "../../parts/Modal"
import { ReloadPrompt } from "../../shell/ReloadPrompt/ReloadPrompt"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  bestEffort,
  checkSpentViaPaylinkService,
  type After,
  dataKey,
  hardHalt,
  hasMigrationSubmission,
  loadRecords,
  parseMetadataMigrationRecord,
  runMetadataMigration,
  savingsValue,
  type MetadataMigrationRecord,
  type MetadataMigrationSummary,
  paylinkRefundEligibility,
  type ResidualItem,
} from "@obsidion/front-core"
import { useStore, useResource } from "@obsidion/front-core/react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  PaylinkService,
  TokenService,
  type MigrationSourceQuote,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { formatUnits, type Address } from "viem"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import { useAnalytics } from "../../../lib/analytics"
import {
  migrationSource,
  reportMigrationError,
  reportMigrationPrompted,
  reportMigrationStart,
  useMigrationFunnel,
} from "@obsidion/wallet-features/flows/migration/useMigrationFunnel"
import { webStorage } from "../../../platform/storage/WebStorageAdapter"
import { saveSetting } from "../../../platform/storage/deviceKeys"
import type { HistoricResidualSummary } from "@obsidion/wallet-features/flows/migration/historicResiduals"
import {
  migrationFeatureListed,
  probeAccountResiduals,
  reconcilePendingPaylinks,
  type ResidualDestination,
} from "@obsidion/wallet-features/flows/migration/probeAccountResiduals"
import {
  FREEZE_POLL_MS,
  watchForFeature,
  watchForFreeze,
} from "@obsidion/wallet-features/flows/migration/freezeWatch"
import {
  itemNote,
  lockedUntil,
  money,
} from "@obsidion/wallet-features/flows/migration/residualNotes"
import { useSession, useOpenSession } from "../../../session/session"
import { runListedOperation } from "@obsidion/wallet-features/operations/operations"
import {
  useCurrentOperation,
  useLeavingLosesTransaction,
  useReloadAsked,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { upgradeVerdict } from "@obsidion/wallet-features/actionGate"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import { PayWorking } from "../../contacts/PayWorking"
import { UpgradeIntro, UpgradeKeepOpen } from "../UpgradeIntro"
import {
  beforeApproval,
  grantApproval,
  resetApprovals,
} from "@obsidion/wallet-features/flows/migration/approvalGate"
import { useApprovalAsk } from "@obsidion/wallet-features/flows/migration/useApprovalAsk"
import {
  UpgradeChoose,
  UpgradeDone,
  UpgradeFinish,
  UpgradeLeft,
  UpgradeMoving,
  UpgradePreparing,
  UpgradeSign,
} from "../upgradeFlow"
import { BugReportModal } from "../../parts/FeedbackModals"
import { ErrorSheet } from "../../cutover/sheets"
import {
  errorCopy,
  upgradeDoneCopy,
  upgradingCopy,
} from "@obsidion/wallet-features/cutover/cutoverCopy"
import { useNetworkReady } from "@obsidion/wallet-features/flows/cutover/useNetworkReady"
import { notifyIfArmed } from "../../../platform/notify"
import {
  queueProgress,
  upgradeProgress,
  upgradeSteps,
} from "@obsidion/wallet-features/cutover/upgradeProgress"
import { useBackGuard } from "../../../platform/backGuard"
import { useHaltReport } from "../haltReport"
import {
  actionUpgradeTitle,
  checkingLead,
  continueLabel,
  finishingCopy,
  followingLead,
  migrationSummary,
  offerCopy,
  reopenScreen,
  upgradePhaseText,
  upgradeStopReason,
  upgradeStopText,
  upgradeWaitText,
} from "@obsidion/wallet-features/migration/upgradeCopy"
import "../migration.css"
import { sourceChainOpener } from "../../../platform/sourceChain"
import {
  createWebMetadataMigration,
  createWebMetadataMigrationQuietly,
  webMetadataMigrationKey,
} from "@obsidion/wallet-features/flows/migration/createWebMetadataMigration"
import {
  migrationDialogReason,
  useMigrationDialogRequest,
  type MigrationDialogReason,
} from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { setUpgradeStatus } from "@obsidion/wallet-features/flows/migration/upgradeStatus"
import type { UpgradeState } from "@obsidion/wallet-features/migration/upgradeState"
import {
  oldVersionWithdrawals,
  setWithdrawableSources,
} from "@obsidion/wallet-features/flows/migration/oldVersionWithdraw"
import {
  useSponsoredRailPending,
  useSponsoredRailReadFailed,
} from "@obsidion/wallet-features/flows/registration/useSponsoredRailPending"
import {
  markOldHoldingsRead,
  markUpgradeMovesFunds,
  oldHoldingsRead,
  oldVersionScope,
  releaseOldHoldingsWait,
  setOldVersionDestinations,
  upgradeMovedFunds,
} from "@obsidion/wallet-features/flows/migration/oldVersionBalance"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import {
  accountCurrent,
  acquireUpgradeLock,
  checkUpgradeLock,
  releaseUpgradeLock,
} from "@obsidion/wallet-features/flows/migration/upgradeLock"
import { useRecordState } from "@obsidion/wallet-features/flows/migration/useRecordState"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { savingsTotal, sharePriceAt } from "@obsidion/front-core"
import styles from "./MigrationDetectionMount.module.css"
import copy from "@obsidion/wallet-features/migration/MigrationDetectionMount/MigrationDetectionMount.copy"
import { fmt } from "../../../lib/fmt"

const PROBE_AFTER: After = { firstBalance: true }
export const RECORD_CHECK_WAIT_MS = 3_000
const LOCK_RETRY_MS = 12_000

const RESIDUALS_NOTIFICATION_ID = "migration:residuals"
const RUN_NOTIFICATION_ID = "migration:run"
const NO_DESTINATIONS: ReadonlyMap<string, ResidualDestination> = new Map()

function escrowed(row: HistoricResidualSummary["frozenLinks"][number]): boolean {
  const { eligible, reason } = paylinkRefundEligibility(row, 0)
  return eligible || reason === "within-window"
}

export function MigrationDetectionMount({
  transactions,
}: {
  transactions: (onClose: () => void) => ReactNode
}) {
  const analytics = useAnalytics()
  const session = useSession()
  // eslint-disable-next-line local/held-service -- ZKM-1625
  const obsidionWallet = useResource(session.wallet)
  // eslint-disable-next-line local/held-service -- ZKM-1625
  const obsidionAccount = useResource(session.account)
  // eslint-disable-next-line local/held-service -- ZKM-1625
  const tokenService = useResource(session.token)
  const { auth, balances, balanceStore, sipaDeposits, registrations, device, namespace, identity } =
    session
  const named = useStore(identity, (s) => !!s.value?.handle)
  // eslint-disable-next-line local/held-service -- ZKM-1625
  const contractService = useResource(session.contractService)
  const { notifications, milestones } = session
  const { config } = session.page
  const [residuals, setResiduals] = useState<HistoricResidualSummary[]>([])
  const [historic, setHistoric] = useState<OxideEnvTuple[]>()
  const [current, setCurrent] = useState<OxideEnvTuple | null>(null)
  const [destinations, setDestinations] =
    useState<ReadonlyMap<string, ResidualDestination>>(NO_DESTINATIONS)
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0)
  const [migrating, setMigrating] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [scanRevision, setScanRevision] = useState(0)
  const [scanned, setScanned] = useState(false)
  const [probed, setProbed] = useState(false)
  const [manifestUnread, setManifestUnread] = useState(false)
  const [checkFailed, setCheckFailed] = useState(false)
  const [checks, setChecks] = useState(0)
  const [chainTimeUnknown, setChainTimeUnknown] = useState(false)
  const [requested, setRequested] = useState(false)
  const [residualsAsked, setResidualsAsked] = useState(false)
  const [actionAsked, setActionAsked] = useState<Exclude<MigrationDialogReason, string>>()
  const reload = useReloadAsked(session.page, useOpenSession())
  const losesTransaction = useLeavingLosesTransaction(useOpenSession())
  const busy = useUserFlowActive(useSession())
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const [dialogRun, setDialogRun] = useState<{
    source: OxideEnvTuple
    record: MetadataMigrationRecord | null
  } | null>(null)
  const resumeSource = dialogRun?.source ?? null
  const metadataRecord = dialogRun?.record ?? null
  const [upgradeCount, setUpgradeCount] = useState<{ approved: number; total: number }>()
  const [queueRecords, setQueueRecords] = useState<(MetadataMigrationRecord | null)[]>()
  const ringShown = useRef(0)
  const [recordChecked, setRecordChecked] = useState(false)
  const [submittedWithoutRoute, setSubmittedWithoutRoute] = useState("")
  const [registrationAnswer, setRegistrationAnswer] = useState<{
    ask: object
    needed?: boolean
    failed?: boolean
    approvals?: number
  }>()
  const railPending = useSponsoredRailPending(session)
  const railReadFailed = useSponsoredRailReadFailed(session)
  const railUnread = railPending === undefined || railReadFailed
  const [registeredHere, setRegisteredHere] = useState<boolean>()
  const [following, setFollowing] = useState<ReadonlyMap<string, number>>(new Map())
  const migrationRun = useRef<AbortController | undefined>(undefined)
  const ownedSources = useRef(new Set<string>())
  const rescans = useRef(0)
  const [prepared, setPrepared] = useState(false)
  const [handedOff, setHandedOff] = useState(false)
  const [runActive, setRunActive] = useState(false)
  const [signOpen, setSignOpen] = useState(false)
  const [flowRun, setFlowRun] = useState(false)
  const [updatesAccount, setUpdatesAccount] = useState(false)
  const abandoned = useRef(false)
  const [leaving, setLeaving] = useState(false)
  const [errorClosed, setErrorClosed] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const haltReport = useHaltReport(metadataRecord)
  const analyticsConsent = useStore(device, (s) => s.analyticsConsent)
  const [celebrate, setCelebrate] = useState(false)
  const [startedUpdateOnly, setStartedUpdateOnly] = useState(false)
  const navigate = useNavigate()
  const withdrawing = useLocation().pathname.startsWith("/withdraw")
  const networkReady = useNetworkReady(session)
  const ask = useApprovalAsk()
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => () => migrationRun.current?.abort(), [obsidionWallet, obsidionAccount])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionAccount) return
    const account = obsidionAccount.getAddress().toString()
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () =>
      bestEffort(
        "storage.unavailable",
        checkUpgradeLock(session.page, account).then(() => true),
      ).then((checked) => {
        // eslint-disable-next-line local/timer-in-view -- ZKM-1625
        if (!checked && live) timer = setTimeout(check, LOCK_RETRY_MS)
      })
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [session.page, obsidionAccount])
  const account = obsidionAccount?.getAddress().toString()
  const [bootChoice, setBootChoice] = useState<{ account: string; choose: boolean }>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    const record = session.metadataRecordState
    if (!obsidionAccount || !record) return
    const account = obsidionAccount.getAddress().toString()
    let live = true
    const decide = (choose: boolean) => {
      if (live) setBootChoice((now) => (now?.account === account ? now : { account, choose }))
    }
    const answered = upgradeMovedFunds(session.page, account)
    if (answered !== undefined) decide(answered)
    // eslint-disable-next-line local/timer-in-view -- ZKM-1625
    const wait = setTimeout(() => decide(false), RECORD_CHECK_WAIT_MS)
    void bestEffort("migration.recordUnread", record().read()).then((state) => {
      if (state) console.info(`[migration] record ${state} at ${Math.round(sinceLoad())}ms`)
      decide(state === "other")
    })
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [session, config, obsidionAccount])
  const chooseFirst =
    account === undefined
      ? undefined
      : bootChoice?.account === account
      ? bootChoice.choose
      : upgradeMovedFunds(session.page, account)
  const mainBalance = useStore(balances.view)
  const oldHoldings = useOldVersionHoldings(session, session.page.demo.active())
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!oldHoldings.pending) milestones.mark("oldVersionsRead")
  }, [oldHoldings.pending, milestones])
  const savings = useStore(useSession().savingsLine)

  const destinationOf = useCallback(
    (tuple: OxideEnvTuple) => destinations.get(tuple.portal.toLowerCase())?.tuple ?? current,
    [destinations, current],
  )

  const checkSpent = useMemo(
    () =>
      obsidionWallet && obsidionAccount && tokenService && contractService
        ? checkSpentViaPaylinkService(
            new PaylinkService(obsidionWallet, obsidionAccount, tokenService, contractService),
          )
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, contractService],
  )

  const scans = useRef(0)
  const probing = useRef(0)
  const probeRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refresh = useCallback(
    async ({ ifIdle = false }: { ifIdle?: boolean } = {}): Promise<void> => {
      if (!obsidionWallet || !obsidionAccount) return
      if (ifIdle && probing.current > 0) return
      const scan = ++scans.current
      probing.current++
      setRefreshing(true)
      const probed = await bestEffort(
        "scan.incomplete",
        probeAccountResiduals(
          session,
          obsidionWallet,
          obsidionAccount,
          identity.get().value?.handle,
        ).then(
          (found) => ({ found }),
          (error: unknown) => {
            if (
              error instanceof WalletError &&
              error.code === "config.unread" &&
              scan === scans.current
            ) {
              clearTimeout(probeRetry.current)
              // eslint-disable-next-line local/timer-in-view -- ZKM-1625
              probeRetry.current = setTimeout(() => void refresh({ ifIdle: true }), FREEZE_POLL_MS)
            }
            throw error
          },
        ),
      )
      probing.current--
      if (scan === scans.current) setRefreshing(false)
      if (!probed || scan !== scans.current) return
      const { found } = probed
      setScanRevision((n) => n + 1)
      setScanned(!!found)
      if (!found) {
        setResiduals([])
        return
      }
      setCurrent(found.current)
      setOldVersionDestinations(
        session.page,
        found.current.portal,
        found.destinations ?? NO_DESTINATIONS,
      )
      setDestinations(found.destinations ?? NO_DESTINATIONS)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
      setChainTimeUnknown(!!found.chainTimeUnknown)
      setHistoric(found.historic ?? [])
    },
    [session, obsidionWallet, obsidionAccount, identity],
  )
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => () => clearTimeout(probeRetry.current), [refresh])

  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    setRefreshing(true)
    void (async () => {
      if (!(await milestones.after(PROBE_AFTER)) || cancelled) return
      logStep("probe start")
      const found = await probeAccountResiduals(
        session,
        obsidionWallet,
        obsidionAccount,
        identity.get().value?.handle,
      )
      logStep("probe answer")
      if (cancelled) return
      setScanRevision((n) => n + 1)
      setScanned(!!found)
      setProbed(true)
      if (!found) return
      setCurrent(found.current)
      setOldVersionDestinations(
        session.page,
        found.current.portal,
        found.destinations ?? NO_DESTINATIONS,
      )
      setDestinations(found.destinations ?? NO_DESTINATIONS)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
      setChainTimeUnknown(!!found.chainTimeUnknown)
      setHistoric(found.historic ?? [])
    })()
      .catch((error) => {
        console.warn("[migration] boot probe failed:", error)
        if (cancelled) return
        if (error instanceof WalletError && error.code === "config.unread") {
          setManifestUnread(true)
          // eslint-disable-next-line local/timer-in-view -- ZKM-1625
          retry = setTimeout(() => setChecks((n) => n + 1), FREEZE_POLL_MS)
        } else setCheckFailed(true)
      })
      .finally(() => !cancelled && setRefreshing(false))
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [session, config, obsidionWallet, obsidionAccount, checks, milestones, identity])

  const featurePending = residuals
    .filter((r) => r.awaitingFeature)
    .map((r) => r.tuple.portal.toLowerCase())
    .join(",")
  const followRun = useRef<(source: OxideEnvTuple, promptless: boolean, shown?: boolean) => void>(
    () => {},
  )
  const checkedSubmissions = useRef(new Set<string>())
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !current || !historic) return
    if (!contractService || !tokenService) return
    let cancelled = false
    const observing = new AbortController()
    const followed = new Set<string>()
    const isCurrent = (source: OxideEnvTuple) =>
      source.portal.toLowerCase() === current.portal.toLowerCase()
    let stoppedForUser = false
    const follow = async (source: OxideEnvTuple, promptless: boolean, shown = promptless) => {
      const portal = source.portal.toLowerCase()
      if (followed.has(portal)) return
      followed.add(portal)
      const count = (by: number) => (now: ReadonlyMap<string, number>) =>
        new Map(now).set(portal, (now.get(portal) ?? 0) + by)
      setFollowing(count(1))
      try {
        const destination = destinationOf(source)!
        const migration = await createWebMetadataMigrationQuietly(
          {
            wallet: obsidionWallet,
            account: obsidionAccount,
            deposits: sipaDeposits,
            auth,
            own: session,
            sourceChain: sourceChainOpener(session.page, auth),
            handle: identity.get().value?.handle,
            contractService,
            toTokenService: await destinationTokenService(
              obsidionWallet,
              obsidionAccount,
              destination,
              current,
              tokenService,
            ),
            historic: source,
            current: destination,
            ...(isCurrent(source) ? {} : { recoveryOnly: true }),
          },
          observing.signal,
        )
        const unsubscribe = shown
          ? migration.controller.subscribe(() => {
              if (observing.signal.aborted || stoppedForUser) return
              setDialogRun({ source, record: migration.controller.getSnapshot() })
            })
          : () => {}
        try {
          await migration.controller.load()
          const record = await runMetadataMigration(
            migration.controller,
            promptless
              ? {
                  signal: observing.signal,
                  page: session.page,
                  promptless: true,
                  exclusive: backgroundSend(session),
                }
              : {
                  signal: observing.signal,
                  page: session.page,
                  observeOnly: true,
                  exclusive: backgroundSend(session),
                },
          )
          if (observing.signal.aborted || !record) return
          if (record.phase === "done") {
            setDialogRun((held) => (held?.source.portal.toLowerCase() === portal ? null : held))
            await session.refreshTransfers?.()
            await refresh()
            return
          }
          stoppedForUser = true
          if (record.halt === "submission") checkedSubmissions.current.add(record.id)
          setDialogRun({ source, record })
        } finally {
          unsubscribe()
        }
      } finally {
        followed.delete(portal)
        setFollowing(count(-1))
      }
    }
    followRun.current = (source, promptless, shown) =>
      void follow(source, promptless, shown).catch((error) => {
        console.warn("[migration] upgrade follow failed:", error)
        if (cancelled) return
        if ((shown ?? promptless) && !stoppedForUser) {
          setDialogRun(null)
        }
        setCheckFailed(true)
      })
    const awaitsFeature = (source: OxideEnvTuple) =>
      destinations.get(source.portal.toLowerCase())?.awaitingFeature ||
      featurePending.split(",").includes(source.portal.toLowerCase())
    void (async () => {
      const records: { source: OxideEnvTuple; record: MetadataMigrationRecord }[] = []
      const waitingForRoute: string[] = []
      for (const source of [current, ...historic]) {
        // eslint-disable-next-line local/legacy-store -- ZKM-1625
        const raw = await webStorage.getItem(
          webMetadataMigrationKey(destinationOf(source) ?? current, source, obsidionAccount),
        )
        if (cancelled) return
        if (!raw) continue
        const record = parseMetadataMigrationRecord(raw)
        if (record.phase === "done") continue
        if (awaitsFeature(source)) {
          if (hasMigrationSubmission(record)) waitingForRoute.push(source.portal.toLowerCase())
        } else records.push({ source, record })
      }
      setSubmittedWithoutRoute(waitingForRoute.join(","))
      const saved = records.filter(
        ({ source }) => !ownedSources.current.has(source.portal.toLowerCase()),
      )
      const onItsOwn = ({ record }: (typeof saved)[number]) =>
        unattended(record) &&
        !(record.halt === "submission" && checkedSubmissions.current.has(record.id))
      const waitsOnUser = saved.filter((run) => !onItsOwn(run))
      const resume =
        waitsOnUser.find(
          ({ record: { approvals } }) => approvals && approvals.approved < approvals.total,
        ) ?? waitsOnUser[0]
      const automatic = saved.filter(onItsOwn)
      for (const run of automatic)
        followRun.current(
          run.source,
          isCurrent(run.source) || run.record.phase !== "arriving",
          !migrationRun.current && !resume && isCurrent(run.source),
        )
      if (resume) {
        setDialogRun(resume)
        setUpgradeCount(upgradeApprovals(saved))
      } else {
        setRecordChecked(true)
        if ((automatic.length || waitingForRoute.length) && !migrationRun.current) {
          setFlowRun(true)
          setHandedOff(true)
          setUpdatesAccount(automatic.some(({ source }) => isCurrent(source)))
          setStartedUpdateOnly(
            !waitingForRoute.length && automatic.every(({ source }) => isCurrent(source)),
          )
        }
      }
    })().catch((error) => {
      console.warn("[migration] metadata probe failed:", error)
      if (!cancelled) setCheckFailed(true)
    })
    return () => {
      cancelled = true
      observing.abort()
      followRun.current = () => {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1625
  }, [
    obsidionWallet,
    obsidionAccount,
    current,
    historic,
    contractService,
    tokenService,
    destinationOf,
    featurePending,
  ])

  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionWallet) return
    void bestEffort(
      "paylink.statusUnread",
      reconcilePendingPaylinks(session, obsidionWallet, checkSpent),
    )
  }, [session, obsidionWallet, checkSpent, scanRevision])

  const metadataFlow = !!current?.accountMetadataRegistry
  const [checked, setChecked] = useState<{
    residuals: HistoricResidualSummary[]
    quotes: ReadonlyMap<string, MigrationSourceQuote>
    prices: ReadonlyMap<string, bigint>
    failed: boolean
  }>()
  const [holdingsUnread, setHoldingsUnread] = useState(false)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (migrating) return
    const funded = residuals.filter(holdsFunds)
    if (
      !scanned ||
      !historic ||
      !metadataFlow ||
      !obsidionWallet ||
      !obsidionAccount ||
      !current ||
      !tokenService ||
      !contractService ||
      !balanceStore
    ) {
      setChecked(undefined)
      return
    }
    let cancelled = false
    const reading = new AbortController()
    void (async () => {
      const next = new Map<string, MigrationSourceQuote>()
      const prices = new Map<string, bigint>()
      let failed = false
      for (const r of funded) {
        const destination = destinationOf(r.tuple)!
        const portal = destination.portal.toLowerCase()
        if (destination === current || prices.has(portal)) continue
        const price = await bestEffort(
          "price.unavailable",
          sharePriceAt(session.page.chain, destination.portal).catch((error: unknown) => {
            throw new WalletError("price.unavailable", destination.portal, { cause: error })
          }),
        )
        if (price === undefined) failed = true
        else prices.set(portal, price)
      }
      let unread = false
      const quoteOrder = [...historic].sort(
        (a, b) =>
          Number(destinationOf(b) === current) - Number(destinationOf(a) === current) ||
          Number(b.portal === resumeSource?.portal) - Number(a.portal === resumeSource?.portal),
      )
      for (const [read, tuple] of quoteOrder.entries()) {
        if (!cancelled) milestones.progress("oldVersions", read, quoteOrder.length)
        const portal = tuple.portal.toLowerCase()
        const r = residuals.find((x) => x.tuple.portal.toLowerCase() === portal)
        const quoting = !!r && holdsFunds(r)
        if (r && (liveSource(r) || r.awaitingFeature)) continue
        if (!quoting && !(r && holdsBalance(r))) {
          if (r?.incomplete) {
            unread = true
            continue
          }
          const written = await bestEffort(
            "storage.unavailable",
            balanceStore
              .write(
                oldVersionScope(
                  session.page,
                  tuple.portal,
                  obsidionAccount.getAddress().toString(),
                ),
                tuple.l2Token,
                0n,
              )
              .then(() => true),
          )
          if (!written) unread = true
          continue
        }
        const sourceRead = await bestEffort(
          "balance.unread",
          (async () => {
            const destination = destinationOf(tuple)!
            const migration = await createWebMetadataMigrationQuietly(
              {
                wallet: obsidionWallet,
                account: obsidionAccount,
                deposits: sipaDeposits,
                auth,
                own: session,
                sourceChain: sourceChainOpener(session.page, auth),
                handle: identity.get().value?.handle,
                contractService,
                toTokenService: await destinationTokenService(
                  obsidionWallet,
                  obsidionAccount,
                  destination,
                  current,
                  tokenService,
                ),
                historic: tuple,
                current: destination,
                ...(r?.frozen ? { recoveryOnly: true } : {}),
              },
              reading.signal,
              FREEZE_POLL_MS,
              () => setManifestUnread(true),
            )
            if (!(await migration.holdings())) unread = true
            if (quoting) next.set(portal, await migration.service.quote())
            logStep(`quote ${tuple.portal}`)
            return true
          })().catch((error: unknown) => {
            throw new WalletError("balance.unread", tuple.portal, { cause: error })
          }),
        )
        if (!sourceRead) {
          unread = true
          if (quoting) failed = true
        }
      }
      if (cancelled) return
      setChecked({ residuals, quotes: next, prices, failed })
      setHoldingsUnread(unread)
      if (!unread) markOldHoldingsRead(session.page, obsidionAccount.getAddress().toString())
    })()
    return () => {
      cancelled = true
      reading.abort()
    }
  }, [
    session,
    config,
    auth,
    device,
    namespace,
    identity,
    sipaDeposits,
    residuals,
    historic,
    scanned,
    destinationOf,
    metadataFlow,
    resumeSource,
    migrating,
    obsidionWallet,
    obsidionAccount,
    current,
    tokenService,
    contractService,
    balanceStore,
    milestones,
  ])
  const quoted = checked?.residuals === residuals ? checked : undefined
  const quoteOf = (r: HistoricResidualSummary) =>
    metadataFlow ? quoted?.quotes.get(r.tuple.portal.toLowerCase()) : undefined
  const valueOf = (r: HistoricResidualSummary, amount: bigint) => {
    const destination = destinationOf(r.tuple)
    const price = destination ? quoted?.prices.get(destination.portal.toLowerCase()) : undefined
    return price === undefined ? amount : savingsValue(amount, price)
  }
  const followed = (r: HistoricResidualSummary) =>
    (following.get(r.tuple.portal.toLowerCase()) ?? 0) > 0
  const movableState = (r: HistoricResidualSummary) =>
    !metadataFlow || r.awaitingFreeze || r.awaitingFeature
      ? false
      : holdsFunds(r) && r.frozen && !followed(r)
      ? quoteOf(r) && quoteOf(r)!.movable > 0n
      : false

  const awaitingPortals = residuals
    .filter((r) => r.awaitingFreeze)
    .map((r) => r.tuple.portal.toLowerCase())
    .join(",")
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!awaitingPortals) return
    const awaiting = residuals.filter((r) => r.awaitingFreeze).map((r) => r.tuple)
    return watchForFreeze(
      session.page.chain.l1Client(),
      awaiting,
      () => void refresh(),
      session.page.pace,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1625
  }, [awaitingPortals, refresh, session.page.pace])
  const withdrawable = useMemo(
    () =>
      metadataFlow &&
      obsidionWallet &&
      obsidionAccount &&
      current &&
      tokenService &&
      contractService &&
      recordChecked &&
      !resumeSource &&
      !migrating
        ? residuals
            .filter((r) => r.frozen && !r.incomplete && holdsFunds(r) && !followed(r))
            .map((r) => ({
              source: r.tuple,
              savings: destinationOf(r.tuple) !== current,
              open: async (tipRecipient?: Address) => {
                const destination = destinationOf(r.tuple)!
                return createWebMetadataMigration({
                  wallet: obsidionWallet,
                  account: obsidionAccount,
                  deposits: sipaDeposits,
                  auth,
                  own: session,
                  sourceChain: sourceChainOpener(session.page, auth),
                  handle: identity.get().value?.handle,
                  contractService,
                  toTokenService: await destinationTokenService(
                    obsidionWallet,
                    obsidionAccount,
                    destination,
                    current,
                    tokenService,
                  ),
                  historic: r.tuple,
                  current: destination,
                  withdrawal: true,
                  tipRecipient,
                })
              },
              registration: () =>
                createWebMetadataMigration({
                  wallet: obsidionWallet,
                  account: obsidionAccount,
                  deposits: sipaDeposits,
                  auth,
                  own: session,
                  sourceChain: sourceChainOpener(session.page, auth),
                  handle: identity.get().value?.handle,
                  contractService,
                  toTokenService: tokenService,
                  historic: current,
                  current,
                }),
            }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1625
    [
      metadataFlow,
      obsidionWallet,
      obsidionAccount,
      current,
      tokenService,
      contractService,
      recordChecked,
      resumeSource,
      migrating,
      residuals,
      following,
      destinationOf,
    ],
  )
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => setWithdrawableSources(withdrawable), [withdrawable])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => () => setWithdrawableSources([]), [])
  const withdrawn = useStore(oldVersionWithdrawals)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (withdrawn) void refresh()
  }, [withdrawn, refresh])
  const watchedRoutes = [featurePending, submittedWithoutRoute].filter(Boolean).join(",")
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!watchedRoutes || !current || !historic) return
    const portals = new Set(watchedRoutes.split(","))
    const waiting = historic
      .filter((source) => portals.has(source.portal.toLowerCase()))
      .map((source) => ({ source, destination: destinationOf(source) ?? current }))
    return watchForFeature(
      () => migrationFeatureListed(session.page.chain, waiting),
      () => void refresh({ ifIdle: true }),
      session.page.pace,
    )
  }, [
    watchedRoutes,
    current,
    historic,
    destinationOf,
    refresh,
    session.page.pace,
    session.page.chain,
  ])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (migrating || !resumeSource) return
    if (!featurePending.split(",").includes(resumeSource.portal.toLowerCase())) return
    setDialogRun(null)
  }, [migrating, resumeSource, featurePending])
  const fundsOnly = residuals.filter((r) => movableState(r) === true)
  const checkingMovable = residuals.some((r) => movableState(r) === undefined)
  const probeIncomplete = residuals.some((r) => r.incomplete)
  const scanFailed = probeIncomplete || !!quoted?.failed
  const nothingToMove = scanned && recordChecked && !scanFailed && !checkingMovable && !resumeSource
  const registrationAsk = useMemo(
    () =>
      scanned &&
      recordChecked &&
      !probeIncomplete &&
      !resumeSource &&
      metadataFlow &&
      obsidionWallet &&
      obsidionAccount &&
      current &&
      tokenService &&
      contractService
        ? { obsidionWallet, obsidionAccount, current, tokenService, contractService, scanRevision }
        : undefined,
    [
      scanned,
      recordChecked,
      probeIncomplete,
      resumeSource,
      scanRevision,
      metadataFlow,
      obsidionWallet,
      obsidionAccount,
      current,
      tokenService,
      contractService,
    ],
  )
  const registrationNeeded =
    nothingToMove && metadataFlow
      ? registrationAnswer?.ask === registrationAsk
        ? registrationAnswer?.needed
        : undefined
      : false
  const registrationFailed =
    nothingToMove &&
    metadataFlow &&
    registrationAnswer?.ask === registrationAsk &&
    !!registrationAnswer?.failed
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!registrationAsk) return
    const ask = registrationAsk
    let cancelled = false
    const reading = new AbortController()
    void (async () => {
      const migration = await createWebMetadataMigrationQuietly(
        {
          wallet: ask.obsidionWallet,
          account: ask.obsidionAccount,
          deposits: sipaDeposits,
          auth,
          own: session,
          sourceChain: sourceChainOpener(session.page, auth),
          handle: identity.get().value?.handle,
          contractService: ask.contractService,
          toTokenService: ask.tokenService,
          historic: ask.current,
          current: ask.current,
        },
        reading.signal,
        FREEZE_POLL_MS,
        () => setManifestUnread(true),
      )
      const needed = await migration.service.needsMigration()
      logStep("registration answer")
      if (!cancelled) setRegistrationAnswer({ ask, needed })
      if (needed)
        void bestEffort(
          "migration.recordUnread",
          (async () => {
            const approvals = await migration.service.consentApprovals()
            if (!cancelled)
              setRegistrationAnswer((now) => (now?.ask === ask ? { ...now, approvals } : now))
          })(),
        )
    })().catch((error) => {
      console.warn("[migration] registration check failed:", error)
      if (!cancelled) setRegistrationAnswer({ ask, failed: true })
    })
    return () => {
      cancelled = true
      reading.abort()
    }
  }, [session, auth, device, namespace, balanceStore, registrationAsk, sipaDeposits, identity])
  const askRegisteredHere =
    metadataFlow &&
    nothingToMove &&
    registrationNeeded === false &&
    railPending === true &&
    !railUnread &&
    named
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionAccount || !askRegisteredHere) return
    let cancelled = false
    const address = obsidionAccount.getAddress().toString().toLowerCase()
    void bestEffort("storage.unavailable", loadRecords(registrations.view)).then((records) => {
      if (cancelled) return
      if (records) setRegisteredHere(records.some((r) => r.l2Address.toLowerCase() === address))
      else setCheckFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [obsidionAccount, askRegisteredHere, registrations])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionAccount) return
    if (probed && scanned && !metadataFlow)
      markOldHoldingsRead(session.page, obsidionAccount.getAddress().toString())
    releaseOldHoldingsWait(probed && !scanned)
  }, [session.page, obsidionAccount, probed, scanned, metadataFlow])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => () => releaseOldHoldingsWait(false), [])
  const holdingsMissing =
    holdingsUnread &&
    !!obsidionAccount &&
    !oldHoldingsRead(session.page, obsidionAccount.getAddress().toString())
  const source =
    resumeSource ??
    (registrationNeeded ? current : registrationNeeded === false ? fundsOnly[0]?.tuple : undefined)
  const request = useMigrationDialogRequest()
  const seenRequest = useRef(request)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (request === seenRequest.current) return
    seenRequest.current = request
    const reason = migrationDialogReason()
    setRequested(true)
    setResidualsAsked(reason === "residuals")
    setActionAsked(typeof reason === "object" ? reason : undefined)
  }, [request])
  const executing = residuals.find(
    (r) => !!source && r.tuple.portal.toLowerCase() === source.portal.toLowerCase(),
  )
  const moving = (executing && quoteOf(executing)?.movable) ?? 0n
  const registers = !!source && source.portal.toLowerCase() === current?.portal.toLowerCase()
  const followers = registers ? fundsOnly.map((r) => r.tuple) : []
  const funded = !registers || followers.length > 0
  const oldVersion = (portal: string) => portal.toLowerCase() !== current?.portal.toLowerCase()
  const oldRunGoesOn = [...following].some(([portal, n]) => n > 0 && oldVersion(portal))
  const movesNoFunds =
    metadataFlow &&
    fundsOnly.length === 0 &&
    !checkingMovable &&
    !(resumeSource && oldVersion(resumeSource.portal)) &&
    !oldRunGoesOn
  const handsOff = metadataFlow && !registers
  const upgradeSources =
    registers && source
      ? [source, ...followers]
      : handsOff && source
      ? [
          source,
          ...residuals
            .filter(
              (r) =>
                r.frozen &&
                !r.incomplete &&
                holdsFunds(r) &&
                r.tuple.portal.toLowerCase() !== source.portal.toLowerCase() &&
                !followed(r) &&
                quoteOf(r)?.movable,
            )
            .map((r) => r.tuple),
        ].sort(
          (a, b) => Number(destinationOf(b) === current) - Number(destinationOf(a) === current),
        )
      : []
  const legSources = registers ? followers : upgradeSources
  const legs = legSources.length
  const funnelSource = migrationSource(legSources.map((tuple) => tuple.version))
  const runSource =
    source && oldVersion(source.portal) ? migrationSource([source.version]) : undefined
  const queuesUpdateOnly = metadataFlow && registers && upgradeSources.length === 1 && !oldRunGoesOn
  const sourceQuote = !(resumeSource && metadataRecord) && executing && quoteOf(executing)
  const singleSummary: MetadataMigrationSummary | undefined =
    sourceQuote && sourceQuote.fees !== undefined && sourceQuote.approvals !== undefined
      ? { fees: valueOf(executing!, sourceQuote.fees).toString(), approvals: sourceQuote.approvals }
      : undefined
  const registrationApprovals = !registers
    ? 0
    : resumeSource && metadataRecord
    ? metadataRecord.summary?.approvals
    : registrationAnswer?.approvals
  const queueQuotes = upgradeSources
    .slice(registers ? 1 : 0)
    .map((tuple) =>
      residuals.find((r) => r.tuple.portal.toLowerCase() === tuple.portal.toLowerCase()),
    )
    .map((r) => r && { r, quote: quoteOf(r) })
  const quotedSummary =
    (upgradeSources.length > 1 || registers) &&
    registrationApprovals !== undefined &&
    queueQuotes.every(
      (entry) => entry?.quote?.approvals !== undefined && entry.quote.fees !== undefined,
    )
      ? {
          fees: queueQuotes
            .reduce((total, entry) => total + valueOf(entry!.r, entry!.quote!.fees!), 0n)
            .toString(),
          approvals: queueQuotes.reduce(
            (total, entry) => total + entry!.quote!.approvals!,
            registrationApprovals,
          ),
        }
      : singleSummary
  const summary =
    upgradeSources.length === 1 && resumeSource && metadataRecord
      ? metadataRecord.summary
      : quotedSummary
  const lost = { main: 0n, savings: 0n }
  for (const r of residuals) {
    const q = quoteOf(r)
    if (q) {
      const account = destinationOf(r.tuple) === current ? "main" : "savings"
      lost[account] += valueOf(r, (q.fees ?? 0n) + q.stranded + q.waiting)
    }
  }
  const landing =
    mainBalance.known && !oldHoldings.pending
      ? (mainBalance.main?.atomic ?? 0n) + oldHoldings.recordedMain - lost.main
      : undefined
  const heldMain = landing !== undefined && landing < 0n ? 0n : landing
  const savingsHeld = savingsTotal(savings)
  const savingsLanding =
    oldHoldings.recordedSavings > 0n && !oldHoldings.pending && savingsHeld !== undefined
      ? savingsHeld + oldHoldings.recordedSavings - lost.savings
      : undefined
  const heldSavings = savingsLanding !== undefined && savingsLanding < 0n ? 0n : savingsLanding
  const figurePending =
    metadataFlow &&
    !(resumeSource && metadataRecord) &&
    (heldMain === undefined || (oldHoldings.recordedSavings > 0n && heldSavings === undefined))

  const stuck = residuals.flatMap((r) =>
    residualItems(r, {
      metadataFlow,
      quote: quoteOf(r),
      executing:
        r === executing ||
        followed(r) ||
        followers.includes(r.tuple) ||
        (upgradeSources.length > 1 &&
          upgradeSources.some(
            (tuple) => tuple.portal.toLowerCase() === r.tuple.portal.toLowerCase(),
          )),
      value: (amount) => valueOf(r, amount),
    }),
  )
  const notes = stuck.map(itemNote)
  const stuckKey = dataKey(stuck)
  const scanComplete = scanned && !scanFailed && !checkingMovable && !chainTimeUnknown
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!scanComplete) return
    if (stuck.length === 0)
      return void bestEffort("unknown", notifications.retract(RESIDUALS_NOTIFICATION_ID))
    void bestEffort(
      "unknown",
      notifications.report({
        id: RESIDUALS_NOTIFICATION_ID,
        at: session.page.now(),
        kind: "migrationResiduals",
        data: { items: stuck },
      }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1625
  }, [scanComplete, stuckKey, notifications])

  const sourceFollowed = !!source && (following.get(source.portal.toLowerCase()) ?? 0) > 0
  const updateFollowed = !!current && (following.get(current.portal.toLowerCase()) ?? 0) > 0
  const waiting =
    !runActive &&
    !sourceFollowed &&
    !!resumeSource &&
    metadataRecord &&
    !SENT.has(metadataRecord.phase)
      ? metadataRecord.phase
      : undefined
  const followingRun = !!submittedWithoutRoute || [...following.values()].some((n) => n > 0)
  const registerForFollower = followingRun && registrationNeeded === true && !updateFollowed
  const finishing = askRegisteredHere && registeredHere === false
  const settled =
    probed &&
    nothingToMove &&
    fundsOnly.length === 0 &&
    (!metadataFlow ||
      (registrationNeeded === false &&
        !railUnread &&
        (!askRegisteredHere || registeredHere === true)))
  const state: UpgradeState = runActive
    ? "running"
    : waiting
    ? "stopped"
    : followingRun && !registerForFollower
    ? "running"
    : checkFailed || registrationFailed || holdingsMissing
    ? "failed"
    : source && (recordChecked || resumeSource)
    ? "offered"
    : scanFailed
    ? "failed"
    : finishing
    ? "finishing"
    : settled
    ? "none"
    : "checking"
  const retrying = (runActive || sourceFollowed) && metadataRecord?.phase === "needsAttention"
  const runPhase =
    state === "running"
      ? runActive || sourceFollowed
        ? retrying
          ? undefined
          : metadataRecord?.phase
        : "arriving"
      : state === "stopped"
      ? metadataRecord?.phase
      : undefined
  const registration = metadataFlow && (!!source || finishing)
  const lock = useUpgradeLock(
    session,
    obsidionAccount?.getAddress().toString(),
    session.page.demo.active(),
  )
  const complete = state === "none" && lock.checked && lock.state !== "held"
  const keepOpen = metadataFlow && runActive && losesTransaction
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(
    () =>
      setUpgradeStatus({
        state: state === "offered" && registerForFollower ? "stopped" : state,
        phase: runPhase,
        registration,
      }),
    [state, runPhase, registration, registerForFollower],
  )
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => () => setUpgradeStatus({ state: "checking", registration: false }), [])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!obsidionAccount || !metadataFlow) return
    if (state === "offered" || state === "finishing" || state === "none")
      markUpgradeMovesFunds(
        session.page,
        obsidionAccount.getAddress().toString(),
        state === "offered" && funded,
      )
  }, [session.page, obsidionAccount, metadataFlow, state, funded])
  const runStopped =
    !followingRun &&
    (metadataRecord?.phase === "needsAttention" || metadataRecord?.phase === "needsApproval")
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!flowRun || runActive) return
    setLeaving(false)
    if (abandoned.current) {
      abandoned.current = false
      setFlowRun(false)
      setSignOpen(false)
      setRequested(false)
      setResidualsAsked(false)
      setActionAsked(undefined)
    } else if (runStopped || state === "stopped" || state === "failed") {
      setFlowRun(false)
      setRequested(true)
    } else if (complete) {
      setFlowRun(false)
      setCelebrate(true)
    } else if (state === "offered") {
      setFlowRun(false)
      setSignOpen(true)
    }
  }, [flowRun, runActive, state, runStopped, complete])
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (complete) notifyIfArmed(upgradeDoneCopy.title, upgradingCopy.doneNotice)
  }, [complete])
  const preparingShown =
    flowRun &&
    runActive &&
    (keepOpen || (!handedOff && !prepared && !SENT.has(metadataRecord?.phase ?? "")))
  useBackGuard(preparingShown, () => setLeaving(true))
  const [releaseRetries, setReleaseRetries] = useState(0)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (state !== "none" || !obsidionAccount) return
    let timer: ReturnType<typeof setTimeout> | undefined
    void bestEffort(
      "storage.unavailable",
      releaseUpgradeLock(session.page, obsidionAccount.getAddress().toString()).then(() => true),
    ).then((released) => {
      // eslint-disable-next-line local/timer-in-view -- ZKM-1625
      if (!released) timer = setTimeout(() => setReleaseRetries((n) => n + 1), LOCK_RETRY_MS)
    })
    return () => clearTimeout(timer)
  }, [session.page, state, obsidionAccount, releaseRetries])
  const recordState = useRecordState(session)
  const cleared = !upgradeVerdict({
    upgrade: state,
    current: accountCurrent(lock.state, recordState),
    locked: lock.state === "held",
    lockChecked: lock.checked,
  })
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!requested || !cleared || !actionAsked?.then) return
    const run = actionAsked.then
    setRequested(false)
    setActionAsked(undefined)
    run()
  }, [requested, cleared, actionAsked])
  const expected =
    !!chooseFirst &&
    state === "checking" &&
    !manifestUnread &&
    lock.state !== "held" &&
    (!probed || (metadataFlow && residuals.some((r) => movableState(r) !== false)))
  const onScreen = expected && !withdrawing && !reload.asked
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (account && chooseFirst && !(onScreen && !actionAsked))
      setBootChoice({ account, choose: false })
  }, [account, chooseFirst, onScreen, actionAsked])
  const askedOverChoose = onScreen && requested
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!askedOverChoose) return
    console.warn("[migration] a dialog request reached boot's 1 Choose")
    analytics.fireEvent("action_failed", { action: "upgrade:open", code: "unknown" })
  }, [askedOverChoose, analytics])

  const movedOn =
    runActive ||
    recordChecked ||
    (probed && !scanned) ||
    SENT.has(metadataRecord?.phase ?? "preparing")
  const needsYou = waiting ?? (state === "failed" ? "failed" : undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (!needsYou) {
      const retract = async () => {
        if (await notifications.has(RUN_NOTIFICATION_ID))
          await notifications.retract(RUN_NOTIFICATION_ID)
      }
      if (movedOn) void bestEffort("unknown", retract())
      return
    }
    const stop =
      needsYou === "failed" || needsYou === "needsApproval" || needsYou === "needsAttention"
        ? needsYou
        : "paused"
    void bestEffort(
      "unknown",
      notifications.report({
        id: RUN_NOTIFICATION_ID,
        at: session.page.now(),
        kind: "migrationRun",
        data: { stop },
      }),
    )
  }, [needsYou, movedOn, notifications, session.page])
  useMigrationFunnel(session, {
    account,
    record: metadataRecord,
    stop: needsYou,
    source: runSource ?? funnelSource,
    done: complete,
  })

  const left = useRef(false)
  const onLeave = useCallback(() => {
    left.current = true
    setHandedOff(true)
    setRequested(false)
  }, [])

  type QueueJob = MigrationQueueJob & { tuple: OxideEnvTuple }
  const queueJob = async (tuple: OxideEnvTuple, signal: AbortSignal): Promise<QueueJob> => {
    const destination = destinationOf(tuple)!
    const registration = tuple.portal.toLowerCase() === current!.portal.toLowerCase()
    const migration = await createWebMetadataMigrationQuietly(
      {
        wallet: obsidionWallet!,
        account: obsidionAccount!,
        deposits: sipaDeposits,
        auth,
        own: session,
        sourceChain: sourceChainOpener(session.page, auth),
        handle: identity.get().value?.handle,
        contractService: contractService!,
        toTokenService: await destinationTokenService(
          obsidionWallet!,
          obsidionAccount!,
          destination,
          current!,
          tokenService!,
        ),
        historic: tuple,
        current: destination,
        ...(registration ? {} : { recoveryOnly: true }),
      },
      signal,
    )
    await migration.controller.load()
    const residual = residuals.find(
      (r) => r.tuple.portal.toLowerCase() === tuple.portal.toLowerCase(),
    )
    const quote = residual && quoteOf(residual)
    return {
      tuple,
      controller: migration.controller,
      summary: registration
        ? registers && registrationApprovals !== undefined
          ? { fees: "0", approvals: registrationApprovals }
          : undefined
        : quote?.fees !== undefined && quote.approvals !== undefined
        ? { fees: valueOf(residual!, quote.fees).toString(), approvals: quote.approvals }
        : undefined,
    }
  }
  const registrationLead = async (signal: AbortSignal, owned: Set<string>) => {
    if (!obsidionAccount || (following.get(current!.portal.toLowerCase()) ?? 0) > 0)
      return undefined
    const raw = await webStorage.getItem(
      webMetadataMigrationKey(current!, current!, obsidionAccount),
    )
    if (!raw || parseMetadataMigrationRecord(raw).phase === "done") return undefined
    owned.add(current!.portal.toLowerCase())
    return queueJob(current!, signal)
  }
  const queueJobs = async (lead: QueueJob | undefined, signal: AbortSignal) => {
    const jobs = lead ? [lead] : []
    let unavailable: Promise<QueueJob> | undefined
    for (const tuple of upgradeSources) {
      const opening = queueJob(tuple, signal)
      if (tuple.portal.toLowerCase() === current!.portal.toLowerCase()) {
        jobs.push(await opening)
        continue
      }
      const job = await bestEffort(
        "migration.recordUnread",
        opening.catch((error: unknown) => {
          throw new WalletError("migration.recordUnread", tuple.portal, { cause: error })
        }),
      )
      if (job) {
        jobs.push(job)
        continue
      }
      if (signal.aborted) await opening
      unavailable ??= opening
    }
    if (!jobs.length) await unavailable
    return jobs
  }

  const onMigrate = async () => {
    if (migrationRun.current || sourceFollowed || figurePending || !networkReady || !metadataFlow)
      return
    if (
      !source ||
      !current ||
      !obsidionWallet ||
      !obsidionAccount ||
      !tokenService ||
      !contractService
    ) {
      return
    }
    const run = new AbortController()
    migrationRun.current = run
    const owned = new Set(upgradeSources.map((tuple) => tuple.portal.toLowerCase()))
    ownedSources.current = owned
    reportMigrationStart(session.page.platform, obsidionAccount.getAddress().toString(), {
      source: funnelSource,
      batches: summary?.approvals,
      legs,
    })
    resetApprovals()
    grantApproval()
    setFlowRun(metadataFlow)
    setUpdatesAccount(registers || updateFollowed)
    setStartedUpdateOnly(queuesUpdateOnly)
    setSignOpen(false)
    setErrorClosed(false)
    setUpgradeCount(undefined)
    setQueueRecords(undefined)
    ringShown.current = 0
    setMigrating(true)
    setRunActive(true)
    setPrepared(false)
    setHandedOff(false)
    left.current = false
    try {
      const address = obsidionAccount.getAddress().toString()
      await acquireUpgradeLock(session.page, address, heldMain, heldSavings)
      const lead = registers ? undefined : await registrationLead(run.signal, owned)
      if (lead) setUpdatesAccount(true)
      if (upgradeSources.length > 1 || registers || lead) {
        const jobs = await queueJobs(lead, run.signal)
        const handle = identity.get().value?.handle
        const queued = jobs.map((job) => job.tuple.portal.toLowerCase())
        const legsMoving = residuals
          .filter((r) => {
            const portal = r.tuple.portal.toLowerCase()
            return (
              queued.includes(portal) && legSources.some((t) => t.portal.toLowerCase() === portal)
            )
          })
          .reduce((total, r) => total + valueOf(r, quoteOf(r)?.movable ?? 0n), 0n)
        const count = () => {
          const records = jobs.map((job) => job.controller.getSnapshot())
          setQueueRecords(records)
          setUpgradeCount(
            upgradeApprovals(jobs.map((job, i) => ({ record: records[i], summary: job.summary }))),
          )
        }
        try {
          let approved = false
          const sent = await runGatedMigrationQueue(
            session,
            {
              operationId: `migration_${crypto.randomUUID()}`,
              flow: "migration",
              summary:
                legsMoving > 0n || !handle
                  ? migrationSummary(formatUnits(legsMoving, DEFAULT_DECIMALS))
                  : fmt(copy.summary, { handle }),
            },
            jobs,
            {
              signal: run.signal,
              runMetadata: runMetadataMigration,
              page: session.page,
              onPrepared: () => {
                approved = true
                setPrepared(true)
              },
              onRecord: (job, record) => {
                if (run.signal.aborted) return
                setDialogRun({ source: (approved ? job : jobs[0]!).tuple, record })
                count()
              },
              onActive: (job) => {
                const source = (approved ? job : jobs[0]!).tuple
                setDialogRun({ source, record: job.controller.getSnapshot() })
                count()
                return job.controller.subscribe(() => {
                  if (run.signal.aborted) return
                  setDialogRun({ source, record: job.controller.getSnapshot() })
                  count()
                })
              },
              onArriving: (job) => {
                owned.delete(job.tuple.portal.toLowerCase())
                followRun.current(job.tuple, false)
              },
              beforeApproval: () => {
                const { approved, total } = upgradeApprovals(
                  jobs.map((job) => ({
                    record: job.controller.getSnapshot(),
                    summary: job.summary,
                  })),
                )!
                return beforeApproval(approved, total, run.signal)
              },
              onEnd: (sent) => {
                if (!sent) {
                  throw new WalletError(
                    "migration.stopped",
                    "Upgrade stopped before every source was sent",
                  )
                }
              },
            },
          )
          if (sent) {
            setDialogRun(null)
            if (jobs.some((job) => job.controller.getSnapshot()?.phase === "done"))
              await session.refreshTransfers?.()
          }
        } finally {
          owned.clear()
          await refresh()
        }
        return
      }
      const destination = destinationOf(source)!
      const migration = await createWebMetadataMigrationQuietly(
        {
          wallet: obsidionWallet,
          account: obsidionAccount,
          deposits: sipaDeposits,
          auth,
          own: session,
          sourceChain: sourceChainOpener(session.page, auth),
          handle: identity.get().value?.handle,
          contractService,
          toTokenService: await destinationTokenService(
            obsidionWallet,
            obsidionAccount,
            destination,
            current,
            tokenService,
          ),
          historic: source,
          current: destination,
          recoveryOnly: true,
        },
        run.signal,
      )
      const unsubscribe = migration.controller.subscribe(() => {
        if (!run.signal.aborted)
          setDialogRun({ source, record: migration.controller.getSnapshot() })
      })
      try {
        await migration.controller.load()
        setDialogRun({ source, record: migration.controller.getSnapshot() })
        const progress = {
          signal: run.signal,
          page: session.page,
          summary: quotedSummary,
          beforeApproval: (approved: number, total: number) =>
            beforeApproval(approved, total, run.signal),
        }
        const sent = await runListedOperation(
          session,
          flowCancelled(session.page.platform),
          {
            operationId: `migration_${crypto.randomUUID()}`,
            flow: "migration",
            summary: migrationSummary(formatUnits(moving, DEFAULT_DECIMALS)),
          },
          async () => {
            const stopped = (record: MetadataMigrationRecord | null) => {
              run.signal.throwIfAborted()
              if (record?.phase === "needsAttention" || record?.phase === "needsApproval") {
                console.warn("[migration] stopped:", record.error)
                throw new WalletError(
                  "migration.stopped",
                  record.error?.detail ?? record.error?.code,
                )
              }
            }
            const prepared = await session.page.prover.runUserFlow(() =>
              runMetadataMigration(migration.controller, {
                ...progress,
                prepareOnly: true,
                retry: true,
                onPrepared: () => setPrepared(true),
              }),
            )
            stopped(prepared)
            if (!prepared) return prepared
            const record = await runMetadataMigration(migration.controller, {
              ...progress,
              beforeApproval: undefined,
              retry: true,
              prompts: false,
              untilArriving: true,
              exclusive: backgroundSend(session),
              onPrepared: () => setPrepared(true),
            })
            stopped(record)
            return record
          },
        )
        const record =
          sent?.phase === "arriving"
            ? await runMetadataMigration(migration.controller, {
                signal: run.signal,
                page: session.page,
                observeOnly: true,
                exclusive: backgroundSend(session),
              })
            : sent
        if (run.signal.aborted) return
        if (record?.phase === "done") {
          setDialogRun(null)
          await session.refreshTransfers?.()
        }
      } finally {
        unsubscribe()
        owned.clear()
        if (migrationRun.current === run) migrationRun.current = undefined
        setRunActive(false)
        setChecked(undefined)
        rescans.current++
        try {
          await refresh()
        } finally {
          rescans.current--
        }
      }
    } catch (error) {
      if (
        !left.current &&
        !run.signal.aborted &&
        !flowCancelled(session.page.platform)(error) &&
        !(error instanceof WalletError && error.code === "migration.stopped")
      ) {
        reportMigrationError(
          session.page.platform,
          obsidionAccount.getAddress().toString(),
          error,
          runSource,
        )
        session.page.platform.errors.report(error, "migration:upgrade")
      }
    } finally {
      owned.clear()
      if (migrationRun.current === run) migrationRun.current = undefined
      if (!migrationRun.current) {
        setRunActive(false)
        setChecked(undefined)
      }
      if (!migrationRun.current && !rescans.current) setMigrating(false)
    }
  }

  if (account !== undefined && chooseFirst === undefined) return <BootSplash covers />
  if (reload.asked) return <ReloadPrompt onLater={reload.later} />

  const held = lock.state === "held" ? lock : undefined
  const balance = {
    main: held?.main ?? heldMain,
    savings: held?.savings ?? heldSavings ?? savingsHeld,
  }
  const counted = residuals.filter((r) => !liveSource(r) && !r.awaitingFeature && holdsFunds(r))
  const probeBalance =
    probed &&
    mainBalance.known &&
    counted.every((r) => r.sweptDeposits === 0 && destinationOf(r.tuple) === current)
      ? {
          main: counted.reduce((total, r) => total + r.balance, mainBalance.main?.atomic ?? 0n),
          savings: savingsHeld,
        }
      : {}
  const flowApprovals = metadataRecord?.approvals && (upgradeCount ?? metadataRecord.approvals)
  const queued = flowRun ? queueRecords : undefined
  const steps = upgradeSteps(
    queued ? queued.map((record) => record?.phase) : [runPhase],
    !(flowRun ? updatesAccount : updateFollowed),
  )
  const updateOnly = flowRun || celebrate ? startedUpdateOnly : movesNoFunds
  const updating = updateOnly || steps[0] === "active"
  const drawn = queued
    ? queueProgress(queued, flowApprovals, updating)
    : upgradeProgress(runPhase, flowApprovals, updating)
  if (flowRun) ringShown.current = Math.max(ringShown.current, drawn.percent)
  const ring = flowRun ? { ...drawn, percent: ringShown.current } : drawn
  if (celebrate) {
    return (
      <UpgradeDone
        balance={balance}
        updateOnly={updateOnly}
        onClose={() => {
          setCelebrate(false)
          navigate("/")
        }}
      />
    )
  }
  if (flowRun && !(!runActive && (runStopped || abandoned.current))) {
    const waitReason = upgradeWaitText(metadataRecord)
    const preparing = (signing = false) => (
      <UpgradePreparing
        balance={balance}
        ring={ring}
        steps={steps}
        ask={ask}
        signing={signing}
        waitReason={waitReason}
        leaving={leaving}
        sending={prepared}
        updateOnly={updateOnly}
        onStay={() => setLeaving(false)}
        onLeave={() => {
          abandoned.current = true
          setLeaving(false)
          resetApprovals()
          migrationRun.current?.abort()
        }}
        onSign={grantApproval}
        onCancel={() => setLeaving(true)}
      />
    )
    if (runActive && !handedOff) {
      return (
        <OperationHandOff
          until="prepared"
          prepared={prepared}
          onLeave={onLeave}
          renderWorking={(beat) => preparing(beat === "signing")}
        />
      )
    }
    if (preparingShown || (!handedOff && !prepared && !SENT.has(metadataRecord?.phase ?? "")))
      return preparing()
    return (
      <UpgradeMoving
        balance={balance}
        ring={ring}
        steps={steps}
        waitReason={waitReason}
        updateOnly={updateOnly}
      />
    )
  }
  if (
    !runActive &&
    ((metadataFlow && state === "running") ||
      (held && ((!recordChecked && state === "checking") || state === "finishing")))
  ) {
    return (
      <UpgradeMoving
        balance={balance}
        ring={ring}
        steps={steps}
        waitReason={upgradeWaitText(metadataRecord)}
        updateOnly={updateOnly}
      />
    )
  }
  const sign = (
    <UpgradeSign
      balance={balance}
      approvals={state === "stopped" ? undefined : summary?.approvals ?? 1}
      disabled={busy || figurePending || sourceFollowed || !networkReady}
      updateOnly={queuesUpdateOnly || registerForFollower}
      onSign={() => {
        setRequested(false)
        void onMigrate()
      }}
      onClose={() => {
        if (account)
          reportMigrationPrompted(session.page.platform, account, "closed", {
            source: funnelSource,
            legs,
          })
        setSignOpen(false)
        setRequested(false)
        setActionAsked(undefined)
      }}
    />
  )
  const paylinks = residuals.some(
    (r) =>
      r.paylinkCandidates.some((row) => !r.lockedPaylinks.includes(row)) ||
      r.frozenLinks.some(escrowed),
  )
  const halted = hardHalt(metadataRecord)
  const reopen =
    state === "stopped" && metadataRecord ? reopenScreen(metadataRecord, halted) : undefined
  if (metadataFlow && reopen && metadataRecord && !actionAsked && !withdrawing) {
    const resume = () => void onMigrate()
    const support = supportOpen && (
      <BugReportModal
        analyticsConsent={analyticsConsent}
        onAnalyticsConsent={(granted) =>
          void saveSetting(session.database, "analyticsConsent", granted)
        }
        onSent={session.bugReports.sent}
        network={session.page.config.network}
        onClose={() => setSupportOpen(false)}
      />
    )
    if (reopen === "finish") {
      return (
        <>
          <UpgradeFinish balance={balance} onResume={resume} />
          {support}
        </>
      )
    }
    if (reopen === "left") {
      return (
        <UpgradeLeft
          balance={balance}
          onStart={() => {
            if (account)
              reportMigrationPrompted(session.page.platform, account, "upgrade", {
                source: funnelSource,
                legs,
              })
            setSignOpen(true)
          }}
          overlay={signOpen && sign}
        />
      )
    }
    return (
      <UpgradeChoose
        transactions={transactions}
        balance={balance}
        paylinks={paylinks}
        waiting={!networkReady}
        onUpgrade={() => {
          if (halted) {
            setErrorClosed(false)
            return
          }
          if (account)
            reportMigrationPrompted(session.page.platform, account, "upgrade", {
              source: funnelSource,
              legs,
            })
          setSignOpen(true)
        }}
        overlay={
          signOpen
            ? sign
            : supportOpen
            ? support
            : !errorClosed && (
                <ErrorSheet
                  what={upgradeStopReason(metadataRecord)}
                  reference={(metadataRecord.id ?? "").slice(0, 8).toUpperCase()}
                  report={
                    halted
                      ? { status: haltReport.status, onSend: () => void haltReport.send() }
                      : undefined
                  }
                  onRetry={resume}
                  onSupport={() => setSupportOpen(true)}
                  onClose={() => setErrorClosed(true)}
                />
              )
        }
      />
    )
  }
  const choose =
    metadataFlow && state === "offered" && (funded || requested || signOpen || registerForFollower)
  const promptTrigger = requested || signOpen ? "click" : "auto"
  if ((choose || expected) && !withdrawing && !actionAsked) {
    return (
      <UpgradeChoose
        transactions={transactions}
        balance={expected ? (quoted ? balance : probeBalance) : balance}
        paylinks={paylinks}
        waiting={!networkReady}
        checking={expected}
        onShown={
          account
            ? () =>
                reportMigrationPrompted(session.page.platform, account, "shown", {
                  source: funnelSource,
                  trigger: promptTrigger,
                  legs,
                })
            : undefined
        }
        onUpgrade={() => {
          if (account)
            reportMigrationPrompted(session.page.platform, account, "upgrade", {
              source: funnelSource,
              legs,
            })
          setSignOpen(true)
        }}
        onWithdraw={
          registerForFollower || held || (updateOnly && withdrawable.length === 0)
            ? undefined
            : () => {
                if (account)
                  reportMigrationPrompted(session.page.platform, account, "withdraw", {
                    source: funnelSource,
                    legs,
                  })
                navigate("/withdraw")
              }
        }
        overlay={!expected && (signOpen || requested) && sign}
      />
    )
  }

  if (!requested) return null
  const offer = !!source && (state === "offered" || state === "running" || state === "stopped")
  const holding = !!actionAsked && state === "checking"
  const listing =
    !offer &&
    !holding &&
    (state === "none" || state === "checking" || (residualsAsked && state !== "failed"))
  const runsUnread = !recordChecked && !resumeSource
  const retryChecks = () => {
    setCheckFailed(false)
    setChecks((n) => n + 1)
  }

  const close = () => {
    if (!left.current) migrationRun.current?.abort()
    setRequested(false)
    setResidualsAsked(false)
    setActionAsked(undefined)
  }
  if (listing) {
    return (
      <Modal
        variant="bare"
        label={copy.residuals.title}
        className="ww-modal--create"
        step="residuals"
        stepDepth={1}
        onClose={close}
      >
        <div data-testid="migration-residuals-modal" className={styles.migration}>
          <div className="ww-modal__close">
            <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={close} />
          </div>
          <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
            {copy.residuals.title}
          </GradientText>
          {stuck.length > 0 && (
            <ul className={styles.migrationResiduals}>
              {stuck.map((item, i) => (
                <li key={i}>{itemLine(item)}</li>
              ))}
            </ul>
          )}
          {!scanComplete || runsUnread ? (
            <p className="ww-migration__lead">{copy.residuals.checking}</p>
          ) : (
            !stuck.length && <p className="ww-migration__lead">{copy.residuals.none}</p>
          )}
          <PrimaryGradientButton
            title={copy.tryAgain}
            isDisabled={refreshing}
            onClick={() => void refresh()}
          />
          <button
            type="button"
            className={`zkm-btn-reset ${styles.migrationLater}`}
            onClick={close}
          >
            {copy.close}
          </button>
        </div>
      </Modal>
    )
  }
  const phase = metadataRecord && !retrying ? upgradePhaseText(metadataRecord) : undefined
  const title = actionAsked ? actionUpgradeTitle[actionAsked.action] : offerCopy.title
  const working = runActive && !handedOff
  const approvals = metadataRecord?.approvals && (upgradeCount ?? metadataRecord.approvals)
  return (
    <Modal
      variant="bare"
      label={copy.label}
      className="ww-modal--create"
      step={working ? "working" : "offer"}
      stepDepth={working ? 1 : 0}
      onClose={close}
    >
      <div data-testid="migration-detected-modal" className={styles.migration}>
        {working ? (
          <OperationHandOff
            until="prepared"
            prepared={prepared}
            onLeave={onLeave}
            renderWorking={(beat, _label, hint) => (
              <>
                <PayWorking beat={beat} hint={hint} onCancel={close} />
                {approvals && approvals.approved < approvals.total && (
                  <p className="ww-migration__note">
                    {fmt(copy.approve, { n: approvals.approved + 1, total: approvals.total })}
                  </p>
                )}
                <UpgradeKeepOpen />
              </>
            )}
          />
        ) : (
          <>
            <div className="ww-modal__close">
              <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={close} />
            </div>
            {offer ? (
              <UpgradeIntro title={title} lead={offerCopy.lead} />
            ) : holding ? (
              <UpgradeIntro title={title} lead={checkingLead} />
            ) : state === "finishing" ? (
              <UpgradeIntro title={finishingCopy.title} lead={finishingCopy.lead} />
            ) : state === "running" ? (
              <UpgradeIntro title={title} lead={followingLead} />
            ) : (
              <>
                <GradientText
                  gradient="title"
                  size={24}
                  weight={700}
                  style={{ textAlign: "center" }}
                >
                  {copy.checkFailed.title}
                </GradientText>
                <p className="ww-migration__lead">{copy.checkFailed.body}</p>
              </>
            )}
            {offer && state !== "stopped" && metadataFlow && summary && (
              <div className="ww-pay__summary">
                <ConfirmationSheetDetailRow
                  label={copy.approvals}
                  value={String(summary.approvals)}
                />
              </div>
            )}
            {(keepOpen || (metadataFlow && !runActive && offer)) && <UpgradeKeepOpen />}
            {phase && <p className="ww-migration__note">{phase}</p>}
            {metadataRecord?.error && !retrying && (
              <p className="ww-migration__note" role="alert">
                {upgradeStopText(metadataRecord, halted)}
              </p>
            )}
            {offer && metadataFlow && notes.length > 0 && (
              <p className="ww-migration__note">
                {fmt(copy.alsoThere, { notes: notes.join(" · ") })}
              </p>
            )}
            {pendingWithdrawals > 0 && (
              <p className="ww-migration__note" data-testid="migration-pending-withdrawals">
                {fmt(copy.pendingWithdrawals, { count: pendingWithdrawals })}
              </p>
            )}
            {offer && state === "stopped" && halted ? (
              <PrimaryGradientButton
                title={errorCopy.report[haltReport.status]}
                isLoading={haltReport.status === "sending"}
                isDisabled={haltReport.status === "sent"}
                onClick={() => void haltReport.send()}
              />
            ) : offer ? (
              <PrimaryGradientButton
                title={
                  runActive || sourceFollowed
                    ? copy.upgrading
                    : busy
                    ? busyLabel
                    : figurePending
                    ? copy.checkingBalances
                    : resumeSource && metadataRecord
                    ? continueLabel(metadataRecord)
                    : copy.upgradeNow
                }
                isDisabled={busy || runActive || sourceFollowed || figurePending || !networkReady}
                onClick={() => void onMigrate()}
              />
            ) : (
              state === "failed" && (
                <PrimaryGradientButton
                  title={copy.tryAgain}
                  isDisabled={refreshing}
                  onClick={() =>
                    checkFailed || registrationFailed ? retryChecks() : void refresh()
                  }
                />
              )
            )}
            <button
              type="button"
              className={`zkm-btn-reset ${styles.migrationLater}`}
              onClick={close}
            >
              {runActive || sourceFollowed || !offer ? copy.close : copy.maybeLater}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}

function unattended(record: MetadataMigrationRecord): boolean {
  return (
    record.phase === "waiting" ||
    record.phase === "arriving" ||
    (record.phase !== "needsApproval" &&
      record.halt !== "recipient" &&
      record.halt !== "reverted" &&
      hasMigrationSubmission(record))
  )
}

const SENT: ReadonlySet<string> = new Set(["arriving", "done"])

const logStep = (step: string) => console.log(`[migration] ${step} at ${Math.round(sinceLoad())}ms`)

function liveSource(r: HistoricResidualSummary): boolean {
  return !r.frozen && !r.incomplete
}

function holdsFunds(r: HistoricResidualSummary): boolean {
  return r.balance > 0n || (r.frozen && r.sweptDeposits > 0)
}

function holdsBalance(r: HistoricResidualSummary): boolean {
  return holdsFunds(r) || (r.frozen && r.waitingDeposits > 0)
}

function linkTotal(rows: HistoricResidualSummary["paylinkCandidates"]): bigint | undefined {
  if (rows.some((row) => !row.token || row.token.hasUnknownAmount)) return undefined
  return rows.reduce(
    (sum, row) => sum + row.amountAtomic * 10n ** BigInt(DEFAULT_DECIMALS - row.token!.decimals),
    0n,
  )
}

function residualItems(
  r: HistoricResidualSummary,
  v: {
    metadataFlow: boolean
    quote?: MigrationSourceQuote
    executing: boolean
    value: (amount: bigint) => bigint
  },
): ResidualItem[] {
  const items: ResidualItem[] = []
  const awaiting = r.awaitingFreeze ? "awaiting" : r.awaitingFeature ? "awaitingFeature" : undefined
  if (awaiting) {
    if (r.balance > 0n || r.sweptDeposits > 0)
      items.push({
        kind: awaiting,
        amount: r.balance > 0n ? v.value(r.balance) : undefined,
        deposits: r.sweptDeposits,
      })
  } else if (v.quote) {
    if (!v.executing && v.quote.movable > 0n)
      items.push({ kind: "other", amount: v.value(v.quote.movable) })
    if (v.quote.stranded > 0n)
      items.push({ kind: "balance", amount: v.value(v.quote.stranded), stranded: "small" })
  } else if (r.balance > 0n && r.frozen) {
    const stranded = v.metadataFlow ? "small" : "frozen"
    items.push({ kind: "balance", amount: v.value(r.balance), stranded })
  } else if (r.balance > 0n && !v.executing) {
    items.push({ kind: "other", amount: v.value(r.balance) })
  }
  if (r.sweptDeposits > 0 && !awaiting && (r.frozen ? !v.quote : r.balance === 0n))
    items.push({ kind: "unclaimed", count: r.sweptDeposits })
  if (r.inTransitDeposits > 0) {
    const amount = r.inTransitAmount > 0n ? v.value(r.inTransitAmount) : undefined
    items.push({ kind: "transit", count: r.inTransitDeposits, amount })
  }
  const waiting = v.quote ? v.quote.waiting : r.waitingAmount
  if (r.waitingDeposits > 0 && (!v.quote || waiting > 0n)) {
    const amount = waiting > 0n ? v.value(waiting) : undefined
    items.push({ kind: "waiting", count: r.waitingDeposits, amount })
  }
  if (r.unverifiedMoves) items.push({ kind: "unverified", count: r.unverifiedMoves })
  const open = r.paylinkCandidates.filter((row) => !r.lockedPaylinks.includes(row))
  if (open.length > 0) items.push({ kind: "link", count: open.length, amount: linkTotal(open) })
  if (r.lockedPaylinks.length > 0) {
    items.push({
      kind: "locked",
      count: r.lockedPaylinks.length,
      amount: linkTotal(r.lockedPaylinks),
      until: Math.max(...r.lockedPaylinks.map((row) => row.untilClaimable ?? 0)),
    })
  }
  return items
}

const { items: itemCopy } = copy
const deposits = (n: number) => (n === 1 ? itemCopy.deposit : fmt(itemCopy.deposits, { n }))
const links = (n: number) => (n === 1 ? itemCopy.link : fmt(itemCopy.links, { n }))

function itemLine(item: ResidualItem): string {
  const one = "count" in item && item.count === 1
  const sum = item.amount === undefined ? undefined : money(item.amount)
  switch (item.kind) {
    case "balance":
      return fmt(itemCopy.balance, { sum: String(sum) })
    case "other":
      return fmt(itemCopy.other, { sum: String(sum) })
    case "awaiting":
    case "awaitingFeature": {
      const many = fmt(itemCopy.unclaimedMany, { n: item.deposits })
      const held = sum
        ? item.deposits
          ? fmt(itemCopy.heldWith, {
              sum,
              unclaimed: item.deposits === 1 ? itemCopy.unclaimedOne : many,
            })
          : sum
        : item.deposits === 1
        ? itemCopy.unclaimedOneStart
        : many
      const once = item.kind === "awaiting" ? itemCopy.onceFrozen : itemCopy.onceReady
      const one = sum ? !item.deposits : item.deposits === 1
      return fmt(one ? itemCopy.awaitingOne : itemCopy.awaitingMany, { held, once })
    }
    case "unclaimed":
      return sum
        ? fmt(itemCopy.unclaimedSum, { sum })
        : fmt(itemCopy.unclaimedCount, {
            deposits: one
              ? itemCopy.unclaimedOneStart
              : fmt(itemCopy.unclaimedMany, { n: item.count }),
          })
    case "transit":
      return fmt(one ? itemCopy.transitOne : itemCopy.transitMany, {
        what: sum ?? deposits(item.count),
      })
    case "waiting":
      return fmt(one ? itemCopy.waitingOne : itemCopy.waitingMany, {
        what: sum ?? deposits(item.count),
      })
    case "link":
      return sum
        ? fmt(itemCopy.linkSum, { sum, links: links(item.count) })
        : fmt(itemCopy.linkFunds, { links: links(item.count) })
    case "unverified":
      return fmt(itemCopy.unverified, {
        moves:
          item.count === 1 ? itemCopy.savingsMove : fmt(itemCopy.savingsMoves, { n: item.count }),
      })
    case "locked":
      return sum
        ? fmt(itemCopy.lockedSum, { sum, links: links(item.count), until: lockedUntil(item.until) })
        : one
        ? fmt(itemCopy.lockedOne, { until: lockedUntil(item.until) })
        : fmt(itemCopy.lockedMany, { n: item.count, until: lockedUntil(item.until) })
  }
}

async function destinationTokenService(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  destination: OxideEnvTuple,
  current: OxideEnvTuple,
  tokenService: TokenService,
): Promise<TokenService> {
  if (destination === current) return tokenService
  return TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(destination.l2Token))
}
