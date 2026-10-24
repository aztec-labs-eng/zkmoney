import type { MigrationQueueJob } from "./runMigrationQueue"
import { backgroundSend, runGatedMigrationQueue } from "./gatedMigration"
import { reloadPage } from "../../platform/storage/walletStorage"
import { Modal } from "../../ui/Modal"
/**
 * Boot-time migration detection: derives where the signed-in account's upgrade stands from what it
 * still holds on a retired oxide deployment (`probeAccountResiduals`), its saved runs, the sponsored
 * rail's readiness and the registration check, and publishes it (`setUpgradeStatus`) for Home's
 * banner and the bell. The dialog opens only on a request. Mounted inside WalletGate (post-PXE,
 * post-unlock) because the probes need the wallet + account.
 *
 * Paylinks still inside their claim window cannot be refunded yet; `probeAccountResiduals` hands
 * them to `PendingPaylinkMigrationService`, which waits out the window and mints a reclaim
 * notification once chain time passes it.
 *
 * A failed check never breaks the wallet's boot: the state reads `failed`, and trying again checks
 * once more. On an intra-rollup migration "Upgrade now" runs its exit half
 * (`runIntraRollupMigration`) under `OperationHandOff`: the modal shows the working beat, labeled
 * "Publishing your new address" while the arrival publishes, until the passkey signs the burn; then
 * it closes into the bell and the exit and the arrival ride the withdrawal and deposit rails.
 * Residuals with nothing to do right now become a notification.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AppNotificationStore,
  BalanceStorage,
  bootPriority,
  checkSpentViaPaylinkService,
  useBalance,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  useSavingsPosition,
  retryableStop,
  readSavingsPrice,
  readSavingsVault,
  runMetadataMigration,
  savingsValue,
  type MetadataMigrationRecord,
  type MetadataMigrationSummary,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  PaylinkService,
  TokenService,
  type MetadataMigrationService,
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
import { formatUnits, parseUnits, type Address } from "viem"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { usd } from "../../ui/format"
import { TipRow } from "../../ui/TipRow"
import questionMark from "../../assets/migration/question-mark-circle.svg"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import type { HistoricResidualSummary } from "./historicResiduals"
import {
  migrationFeatureListed,
  probeAccountResiduals,
  reconcilePendingPaylinks,
  type ResidualDestination,
} from "./probeAccountResiduals"
import {
  FREEZE_POLL_MS,
  ManifestUnavailableError,
  watchForFeature,
  watchForFreeze,
} from "./freezeWatch"
import { runIntraRollupMigration } from "./runIntraRollupMigration"
import { migrationSummary } from "./migrationArrival"
import { loadMigrationFee, migrationAmounts } from "./migrationFee"
import {
  isFlowCancelled,
  runListedOperation,
  useBusyLabel,
  useLeavingLosesTransaction,
} from "../operations/operations"
import { runUserFlow, useUserFlowActive } from "../provingGate"
import { upgradeVerdict } from "../actionGate"
import { OperationHandOff } from "../operations/OperationHandOff"
import { PayWorking } from "../contacts/PayWorking"
import { UpgradeIntro, UpgradeKeepOpen } from "./UpgradeIntro"
import {
  actionUpgradeTitle,
  checkingLead,
  continueLabel,
  depositToUpgradeCopy,
  finishingCopy,
  followingLead,
  offerCopy,
  upgradePhaseText,
  upgradeStopText,
} from "./upgradeCopy"
import "./migration.css"
import {
  createWebMetadataMigration,
  createWebMetadataMigrationQuietly,
  webMetadataMigrationKey,
} from "./createWebMetadataMigration"
import {
  migrationDialogReason,
  setUpgradeStatus,
  useMigrationDialogRequest,
  type MigrationDialogReason,
  type UpgradeState,
} from "./migrationDialog"
import { setWithdrawableSources, useOldVersionWithdrawals } from "./oldVersionWithdraw"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { DepositScreen } from "../deposit/DepositScreen"
import type { DepositTarget, ShownAddress } from "../deposit/depositTarget"
import { formatDepositDue } from "../onboarding/steps/DepositTermsRows"
import {
  useSponsoredRailPending,
  useSponsoredRailReadFailed,
} from "../onboarding/sponsoredRailReadiness"
import { getPendingStore } from "../onboarding/webRegistration"
import {
  markOldHoldingsRead,
  oldHoldingsRead,
  oldVersionScope,
  releaseOldHoldingsWait,
  setOldVersionDestinations,
  useOldVersionHoldings,
} from "./oldVersionBalance"
import {
  acquireUpgradeLock,
  checkUpgradeLock,
  releaseUpgradeLock,
  useUpgradeLock,
} from "./upgradeLock"

export const PROFILE_REPOINT_POLL_MS = 5 * 60_000
/** How long a failed read or release of the upgrade lock waits before it is tried again. */
const LOCK_RETRY_MS = 12_000

const RESIDUALS_NOTIFICATION_ID = "migration:residuals"
const RUN_NOTIFICATION_ID = "migration:run"
const NO_DESTINATIONS: ReadonlyMap<string, ResidualDestination> = new Map()

/** The upgrade stopped for the user: the dialog and the bell say why. */
class UpgradeStopped extends Error {}

function useProfileRepoint(): boolean {
  const booted = getConfig().oxideProfile.portal.toLowerCase()
  const { data } = useQuery({
    queryKey: ["profile-portal", booted],
    queryFn: () => fetchLiveProfilePortal(),
    initialData: booted,
    staleTime: PROFILE_REPOINT_POLL_MS,
    refetchInterval: PROFILE_REPOINT_POLL_MS,
    refetchOnWindowFocus: true,
    retry: false,
  })
  return data.toLowerCase() !== booted
}

function lockedUntilLabel(rows: HistoricResidualSummary["lockedPaylinks"]): string {
  const latest = Math.max(...rows.map((r) => r.untilClaimable ?? 0))
  return new Date(latest * 1000).toLocaleDateString()
}

export function MigrationDetectionMount() {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, loadAssets } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const [residuals, setResiduals] = useState<HistoricResidualSummary[]>([])
  const [historic, setHistoric] = useState<OxideEnvTuple[]>()
  const [current, setCurrent] = useState<OxideEnvTuple | null>(null)
  const [destinations, setDestinations] =
    useState<ReadonlyMap<string, ResidualDestination>>(NO_DESTINATIONS)
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0)
  const [migrating, setMigrating] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [scanRevision, setScanRevision] = useState(0)
  // The last probe ran to a result: a locked wallet or a manifest with no history reads nothing.
  const [scanned, setScanned] = useState(false)
  // The boot probe answered, with or without history.
  const [probed, setProbed] = useState(false)
  // A check of the old versions failed; `checks` runs them all again.
  const [checkFailed, setCheckFailed] = useState(false)
  const [checks, setChecks] = useState(0)
  const [chainTimeUnknown, setChainTimeUnknown] = useState(false)
  // The dialog opens only on request; with nothing to move or register it lists what is left.
  const [requested, setRequested] = useState(false)
  // The residuals row asked: the dialog lists what is left unless it offers the upgrade.
  const [residualsAsked, setResidualsAsked] = useState(false)
  // An action asked: the sheet is titled for it, and a held one starts once no upgrade is needed.
  const [actionAsked, setActionAsked] = useState<Exclude<MigrationDialogReason, string>>()
  const repointed = useProfileRepoint()
  const [repointDismissed, setRepointDismissed] = useState(false)
  // Its Reload would end a running proof, so the prompt waits for the transaction to settle.
  const losesTransaction = useLeavingLosesTransaction()
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const [resumeSource, setResumeSource] = useState<OxideEnvTuple | null>(null)
  const [metadataRecord, setMetadataRecord] = useState<MetadataMigrationRecord | null>(null)
  // No unfinished migration record was found for this account.
  const [recordChecked, setRecordChecked] = useState(false)
  // What the registration check answered, for the inventory and session it was asked under.
  const [registrationAnswer, setRegistrationAnswer] = useState<{ ask: object; needed: boolean }>()
  const railPending = useSponsoredRailPending()
  const railReadFailed = useSponsoredRailReadFailed()
  // A failed readiness read is no answer: the account is neither finishing nor settled on it.
  const railUnread = railPending === undefined || railReadFailed
  // This browser registered the account on this version, so it is not finishing an upgrade.
  const [registeredHere, setRegisteredHere] = useState<boolean>()
  const [funding, setFunding] = useState<Awaited<ReturnType<MetadataMigrationService["funding"]>>>()
  // What a deposit that funds the upgrade takes, before there is a run to read it from.
  const [terms, setTerms] =
    useState<Awaited<ReturnType<MetadataMigrationService["fundingTerms"]>>>()
  // The deposit screen funds the upgrade in place of the dialog.
  const [depositing, setDepositing] = useState(false)
  // Followers of each arriving upgrade's source: its funds already move, so it is not offered.
  const [following, setFollowing] = useState<ReadonlyMap<string, number>>(new Map())
  const migrationRun = useRef<AbortController | undefined>(undefined)
  // Scans that follow a run; quotes wait for the last one.
  const rescans = useRef(0)
  // The user's start has approved and proven everything: the dialog hands the run to the bell.
  const [prepared, setPrepared] = useState(false)
  const [handedOff, setHandedOff] = useState(false)
  // The run itself, not the scan that follows it.
  const [runActive, setRunActive] = useState(false)
  useEffect(() => () => migrationRun.current?.abort(), [obsidionWallet, obsidionAccount])
  useEffect(() => {
    if (!obsidionAccount) return
    const account = obsidionAccount.getAddress().toString()
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () =>
      checkUpgradeLock(account).catch((error) => {
        console.warn("[migration] upgrade lock check failed:", error)
        if (live) timer = setTimeout(check, LOCK_RETRY_MS)
      })
    void check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [obsidionAccount])
  const { walletBalance, balanceKnown } = useBalance()
  const oldHoldings = useOldVersionHoldings()
  const savings = useSavingsPosition()

  // A source moves into the pinned deployment, or into the product of its asset.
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

  // Only the latest scan answers for the inventory.
  const scans = useRef(0)
  // Probes in flight, and the timer that probes again after the manifest could not be read.
  const probing = useRef(0)
  const probeRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /**
   * Probes again. `ifIdle` (a timer's probe) starts nothing while a probe is in flight, so a probe
   * slower than the timer still lands. A manifest that cannot be read keeps the last scan, shows
   * nothing, and is read again soon.
   */
  const refresh = useCallback(
    async ({ ifIdle = false }: { ifIdle?: boolean } = {}): Promise<void> => {
      if (!obsidionWallet || !obsidionAccount) return
      if (ifIdle && probing.current > 0) return
      const scan = ++scans.current
      probing.current++
      setRefreshing(true)
      let found: Awaited<ReturnType<typeof probeAccountResiduals>>
      try {
        found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
      } catch (error) {
        console.warn("[migration] re-probe failed:", error)
        if (error instanceof ManifestUnavailableError && scan === scans.current) {
          clearTimeout(probeRetry.current)
          probeRetry.current = setTimeout(() => void refresh({ ifIdle: true }), FREEZE_POLL_MS)
        }
        return
      } finally {
        probing.current--
        if (scan === scans.current) setRefreshing(false)
      }
      if (scan !== scans.current) return
      setScanRevision((n) => n + 1)
      setScanned(!!found)
      if (!found) {
        setResiduals([])
        return
      }
      setCurrent(found.current)
      setOldVersionDestinations(found.current.portal, found.destinations ?? NO_DESTINATIONS)
      setDestinations(found.destinations ?? NO_DESTINATIONS)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
      setChainTimeUnknown(!!found.chainTimeUnknown)
      // A source that froze since the last probe is historic now.
      setHistoric(found.historic ?? [])
    },
    [obsidionWallet, obsidionAccount],
  )
  useEffect(() => () => clearTimeout(probeRetry.current), [refresh])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    // A retry's probe holds every Try again, as a re-probe does.
    setRefreshing(true)
    void (async () => {
      await bootPriority.whenReady("migrationProbe")
      if (cancelled) return
      const found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
      if (cancelled) return
      setScanRevision((n) => n + 1)
      setScanned(!!found)
      setProbed(true)
      if (!found) return
      setCurrent(found.current)
      setOldVersionDestinations(found.current.portal, found.destinations ?? NO_DESTINATIONS)
      setDestinations(found.destinations ?? NO_DESTINATIONS)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
      setChainTimeUnknown(!!found.chainTimeUnknown)
      setHistoric(found.historic ?? [])
    })()
      .catch((error) => {
        console.warn("[migration] boot probe failed:", error)
        if (cancelled) return
        // A manifest that cannot be read is no failed check: the check runs again soon, and
        // nothing shows meanwhile.
        if (error instanceof ManifestUnavailableError)
          retry = setTimeout(() => setChecks((n) => n + 1), FREEZE_POLL_MS)
        else setCheckFailed(true)
      })
      .finally(() => {
        if (!cancelled) setRefreshing(false)
      })
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [obsidionWallet, obsidionAccount, checks])

  // The sources that wait for their migration feature: a saved run of one waits with it.
  const featurePending = residuals
    .filter((r) => r.awaitingFeature)
    .map((r) => r.tuple.portal.toLowerCase())
    .join(",")
  // Follows a source's saved run to its end, one follower per source; the dialog's start hands its
  // run here once what is left needs no user. A `shown` run is the one the dialog shows.
  const followRun = useRef<(source: OxideEnvTuple, promptless: boolean, shown?: boolean) => void>(
    () => {},
  )
  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !current || !historic) return
    let cancelled = false
    const observing = new AbortController()
    const followed = new Set<string>()
    // With nothing on an old version to move, the run's source is this version: the user funds it.
    const isCurrent = (source: OxideEnvTuple) =>
      source.portal.toLowerCase() === current.portal.toLowerCase()
    // An arriving run finishes from chain evidence with no click, no prompt and no send. A
    // `promptless` one also sends what needs no prompt, one step at a time in the background, and,
    // unless it is not `shown`, is the run the dialog shows. Either asks for the dialog only if it
    // stops for the user.
    const follow = async (source: OxideEnvTuple, promptless: boolean, shown = promptless) => {
      if (!contractService || !tokenService) return
      const portal = source.portal.toLowerCase()
      if (followed.has(portal)) return
      followed.add(portal)
      const count = (by: number) => (now: ReadonlyMap<string, number>) =>
        new Map(now).set(portal, (now.get(portal) ?? 0) + by)
      setFollowing(count(1))
      try {
        const destination = destinationOf(source)!
        const session = await createWebMetadataMigrationQuietly(
          {
            wallet: obsidionWallet,
            account: obsidionAccount,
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
            // An old version's run moves only funds, and waits for the registration run.
            ...(isCurrent(source) ? {} : { recoveryOnly: true }),
          },
          observing.signal,
        )
        const unsubscribe = shown
          ? session.controller.subscribe(() => {
              if (observing.signal.aborted) return
              setResumeSource(source)
              setMetadataRecord(session.controller.getSnapshot())
            })
          : () => {}
        try {
          await session.controller.load()
          const record = await runMetadataMigration(
            session.controller,
            promptless
              ? {
                  signal: observing.signal,
                  promptless: true,
                  exclusive: backgroundSend,
                  onProgress: fundingProgress(session, observing.signal, setFunding),
                }
              : // A re-send of a late batch waits its turn on the prover too.
                { signal: observing.signal, observeOnly: true, exclusive: backgroundSend },
          )
          if (observing.signal.aborted || !record) return
          if (record.phase === "done") {
            if (shown) setResumeSource(null)
            await loadAssets()
            await refresh()
            return
          }
          setResumeSource(source)
          setMetadataRecord(record)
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
        // Not known to be paused: the failed check's retry reads the run again.
        if (shown ?? promptless) {
          setResumeSource(null)
          setMetadataRecord(null)
        }
        setCheckFailed(true)
      })
    const awaitsFeature = (source: OxideEnvTuple) =>
      featurePending.split(",").includes(source.portal.toLowerCase())
    void (async () => {
      for (const source of [...historic, current]) {
        // Its run waits with the source: the source shows as waiting, and nothing offers to continue
        // the run until the migration route is back.
        if (awaitsFeature(source)) continue
        const raw = await webStorage.getItem(
          webMetadataMigrationKey(destinationOf(source) ?? current, source, obsidionAccount),
        )
        if (cancelled) return
        if (!raw) continue
        const record = JSON.parse(raw) as MetadataMigrationRecord
        if (record.phase === "done") continue
        // A waiting run goes on in the background by itself; the dialog keeps showing what it shows.
        if (record.phase === "waiting") {
          followRun.current(source, true, false)
          continue
        }
        if (record.phase === "arriving" || (isCurrent(source) && unattended(record))) {
          followRun.current(source, record.phase !== "arriving")
          continue
        }
        setResumeSource(source)
        setMetadataRecord(record)
        return
      }
      setRecordChecked(true)
    })().catch((error) => {
      console.warn("[migration] metadata probe failed:", error)
      if (!cancelled) setCheckFailed(true)
    })
    return () => {
      cancelled = true
      observing.abort()
      followRun.current = () => {}
    }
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

  useEffect(() => {
    if (!obsidionWallet) return
    void reconcilePendingPaylinks(obsidionWallet, checkSpent).catch((error) =>
      console.warn("[migration] paylink reconcile failed:", error),
    )
  }, [obsidionWallet, checkSpent, scanRevision])

  // A destination with the metadata-update SIPA settles every source through it.
  const metadataFlow = !!current?.updateMetadataSIPAImplementation
  // Through the metadata flow a source moves what its batches afford, quoted from chain. A quote
  // belongs to the scan it was taken for; a newer scan's sources are unquoted until it lands.
  const [checked, setChecked] = useState<{
    residuals: HistoricResidualSummary[]
    quotes: ReadonlyMap<string, MigrationSourceQuote>
    /** The sUSDS share price of each destination other than the pinned one, by portal. */
    prices: ReadonlyMap<string, bigint>
    failed: boolean
  }>()
  // The last scan left an old version's holdings unread.
  const [holdingsUnread, setHoldingsUnread] = useState(false)
  useEffect(() => {
    // A running migration moves the funds it would quote; it quotes them again once it stops.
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
      !contractService
    ) {
      setChecked(undefined)
      return
    }
    let cancelled = false
    // A manifest that cannot be read holds the quote, which reads as still checking, until it can.
    const reading = new AbortController()
    void (async () => {
      const next = new Map<string, MigrationSourceQuote>()
      const prices = new Map<string, bigint>()
      let failed = false
      // A product destination holds sUSDS: its share price values its sources in dollars.
      for (const r of funded) {
        const destination = destinationOf(r.tuple)!
        const portal = destination.portal.toLowerCase()
        if (destination === current || prices.has(portal)) continue
        try {
          const client = l1PublicClient(getConfig())
          const vault = await readSavingsVault(client, destination.portal as `0x${string}`)
          prices.set(portal, (await readSavingsPrice(client, vault)).sharePrice)
        } catch (error) {
          failed = true
          console.warn(`[migration] share price read failed for ${destination.portal}:`, error)
        }
      }
      let unread = false
      const quoteOrder = [...historic].sort(
        (a, b) =>
          Number(destinationOf(b) === current) - Number(destinationOf(a) === current) ||
          Number(b.portal === resumeSource?.portal) - Number(a.portal === resumeSource?.portal),
      )
      for (const tuple of quoteOrder) {
        const portal = tuple.portal.toLowerCase()
        const r = residuals.find((x) => x.tuple.portal.toLowerCase() === portal)
        const quoting = !!r && holdsFunds(r)
        // A source waiting for its migration feature is not quoted until the feature appears.
        if (r && (liveSource(r) || r.awaitingFeature)) continue
        if (!quoting && !(r && holdsBalance(r))) {
          // Only a complete scan says a source holds nothing.
          if (r?.incomplete) {
            unread = true
            continue
          }
          await BalanceStorage.get(webStorage)
            .updateBalance(
              oldVersionScope(tuple.portal, obsidionAccount.getAddress().toString()),
              tuple.l2Token,
              0n,
              undefined,
              { strict: true },
            )
            .catch((error) => {
              unread = true
              console.warn("[migration] holdings write failed:", error)
            })
          continue
        }
        try {
          const destination = destinationOf(tuple)!
          const session = await createWebMetadataMigrationQuietly(
            {
              wallet: obsidionWallet,
              account: obsidionAccount,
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
              // A frozen source moves only funds, through its destination's migration executor.
              ...(r?.frozen ? { recoveryOnly: true } : {}),
            },
            reading.signal,
          )
          if (!(await session.holdings())) unread = true
          if (quoting) next.set(portal, await session.service.quote())
        } catch (error) {
          unread = true
          if (quoting) failed = true
          console.warn(`[migration] old version read failed for ${tuple.portal}:`, error)
        }
      }
      if (cancelled) return
      setChecked({ residuals, quotes: next, prices, failed })
      setHoldingsUnread(unread)
      if (!unread) markOldHoldingsRead(obsidionAccount.getAddress().toString())
    })()
    return () => {
      cancelled = true
      reading.abort()
    }
  }, [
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
  ])
  const quoted = checked?.residuals === residuals ? checked : undefined
  const quoteOf = (r: HistoricResidualSummary) =>
    metadataFlow ? quoted?.quotes.get(r.tuple.portal.toLowerCase()) : undefined
  // A source's amount in DAI: an sUSDS source's at its destination's share price.
  const valueOf = (r: HistoricResidualSummary, amount: bigint) => {
    const destination = destinationOf(r.tuple)
    const price = destination ? quoted?.prices.get(destination.portal.toLowerCase()) : undefined
    return price === undefined ? amount : savingsValue(amount, price)
  }
  // Without the metadata flow a live balance moves whole, and nothing moves a frozen source.
  // Without the metadata flow a live balance moves whole, and nothing moves a frozen source. With it,
  // only a frozen source moves: the old portal is frozen before this version reaches users.
  const followed = (r: HistoricResidualSummary) =>
    (following.get(r.tuple.portal.toLowerCase()) ?? 0) > 0
  // Nothing moves a source awaiting its freeze. A live source moves only into the pinned deployment.
  const movableState = (r: HistoricResidualSummary) =>
    r.awaitingFreeze || r.awaitingFeature
      ? false
      : !metadataFlow
      ? !r.frozen && r.balance > 0n && destinationOf(r.tuple) === current
      : holdsFunds(r) && r.frozen && !followed(r)
      ? quoteOf(r) && quoteOf(r)!.movable > 0n
      : false

  // The freeze turns a source awaiting it into a frozen one, which the next probe offers to move.
  const awaitingPortals = residuals
    .filter((r) => r.awaitingFreeze)
    .map((r) => r.tuple.portal.toLowerCase())
    .join(",")
  useEffect(() => {
    if (!awaitingPortals) return
    const awaiting = residuals.filter((r) => r.awaitingFreeze).map((r) => r.tuple)
    return watchForFreeze(awaiting, () => void refresh())
    // `awaitingPortals` names the watched set; a new residuals array alone does not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingPortals, refresh])
  // Withdraw refunds a frozen source to L1 instead, while no upgrade run holds its funds.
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
                  tipRecipient,
                })
              },
            }))
        : [],
    // `following` is what `followed` reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  useEffect(() => setWithdrawableSources(withdrawable), [withdrawable])
  useEffect(() => () => setWithdrawableSources([]), [])
  const withdrawn = useOldVersionWithdrawals()
  useEffect(() => {
    if (withdrawn) void refresh()
  }, [withdrawn, refresh])
  // A frozen source waits for its destination's migration feature: each poll reads only the
  // manifest again, and probes again once a waiting source has a route, with no reload.
  useEffect(() => {
    if (!featurePending || !current) return
    const waiting = residuals
      .filter((r) => r.awaitingFeature)
      .map((r) => ({ source: r.tuple, destination: destinationOf(r.tuple) ?? current }))
    return watchForFeature(
      () => migrationFeatureListed(waiting),
      () => void refresh({ ifIdle: true }),
    )
    // `featurePending` names the watched set; a new residuals array alone does not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featurePending, current, destinationOf, refresh])
  // Without the metadata flow, a live balance moves whole and also carries the account over.
  const migratable = metadataFlow
    ? undefined
    : residuals.find((r) => movableState(r) === true && destinationOf(r.tuple) === current) ??
      residuals.find((r) => movableState(r) === true)
  // With it, every movable source is frozen and moves only funds, through its destination's
  // migration executor. None updates the registration: that is the DAI deposit's.
  const fundsOnly = metadataFlow ? residuals.filter((r) => movableState(r) === true) : []
  // A source still being checked is neither offered nor written off yet.
  const checkingMovable = residuals.some((r) => movableState(r) === undefined)
  const scanFailed = residuals.some((r) => r.incomplete) || !!quoted?.failed
  // Only a complete inventory with nothing to move or resume falls through to the registration
  // update, so an unreadable source never reads as an empty one.
  const nothingToMove =
    scanned && recordChecked && !scanFailed && !checkingMovable && !migratable && !resumeSource
  // The registration check this inventory asks for; none when there is nothing to move.
  const registrationAsk = useMemo(
    () =>
      nothingToMove &&
      metadataFlow &&
      obsidionWallet &&
      obsidionAccount &&
      current &&
      tokenService &&
      contractService
        ? { obsidionWallet, obsidionAccount, current, tokenService, contractService }
        : undefined,
    [
      nothingToMove,
      metadataFlow,
      obsidionWallet,
      obsidionAccount,
      current,
      tokenService,
      contractService,
    ],
  )
  // Nothing on a retired version can move, and the account still has to update its registration.
  // Undefined until this inventory's own check answers, so an earlier answer never stands in.
  const registrationOnly =
    nothingToMove && metadataFlow
      ? registrationAnswer?.ask === registrationAsk
        ? registrationAnswer?.needed
        : undefined
      : false
  useEffect(() => {
    if (!registrationAsk) return
    const ask = registrationAsk
    let cancelled = false
    // A manifest that cannot be read holds the check, which reads as still checking, until it can.
    const reading = new AbortController()
    void (async () => {
      const session = await createWebMetadataMigrationQuietly(
        {
          wallet: ask.obsidionWallet,
          account: ask.obsidionAccount,
          contractService: ask.contractService,
          toTokenService: ask.tokenService,
          historic: ask.current,
          current: ask.current,
        },
        reading.signal,
      )
      const needed = await session.service.needsMigration()
      if (!cancelled) setRegistrationAnswer({ ask, needed })
      // Display only: a failed read leaves the sheet unpriced and never fails the check.
      if (needed)
        void (async () => {
          const next = await session.service.fundingTerms()
          if (!cancelled) setTerms(next)
        })().catch((error) => console.warn("[migration] funding terms read failed:", error))
    })().catch((error) => {
      console.warn("[migration] registration check failed:", error)
      if (!cancelled) setCheckFailed(true)
    })
    return () => {
      cancelled = true
      reading.abort()
    }
  }, [registrationAsk])
  // Only a named account that would otherwise read as finishing needs this browser's records. A
  // nameless one has no registration to finish.
  const askRegisteredHere =
    metadataFlow &&
    nothingToMove &&
    registrationOnly === false &&
    railPending === true &&
    !railUnread &&
    !!loadWalletIdentity()?.handle
  useEffect(() => {
    if (!obsidionAccount || !askRegisteredHere) return
    let cancelled = false
    const address = obsidionAccount.getAddress().toString().toLowerCase()
    const store = getPendingStore()
    void store
      .load()
      .then(() => {
        if (cancelled) return
        setRegisteredHere(store.list().some((r) => r.l2Address.toLowerCase() === address))
      })
      .catch((error) => console.warn("[migration] registration record read failed:", error))
    return () => {
      cancelled = true
    }
  }, [obsidionAccount, askRegisteredHere])
  // Home waits until a check reads every old version, unless the deployment counts none. With the
  // wallet locked nothing can be read in this page.
  useEffect(() => {
    if (!obsidionAccount) return
    if (probed && scanned && !metadataFlow)
      markOldHoldingsRead(obsidionAccount.getAddress().toString())
    releaseOldHoldingsWait(probed && !scanned)
  }, [obsidionAccount, probed, scanned, metadataFlow])
  useEffect(() => () => releaseOldHoldingsWait(false), [])
  // No check has read every old version yet, and the last one left one unread.
  const holdingsMissing =
    holdingsUnread && !!obsidionAccount && !oldHoldingsRead(obsidionAccount.getAddress().toString())
  // TODO: this changes when the zero-fee record update lands: users will keep their tag without a
  // DAI deposit. Until then, frozen sources move only funds, an outdated registration is updated
  // through the DAI deposit, and those funds move after it.
  const source =
    resumeSource ??
    migratable?.tuple ??
    (registrationOnly ? current : registrationOnly === false ? fundsOnly[0]?.tuple : undefined)
  const request = useMigrationDialogRequest()
  const seenRequest = useRef(request)
  useEffect(() => {
    if (request === seenRequest.current) return
    seenRequest.current = request
    const reason = migrationDialogReason()
    setRequested(true)
    setResidualsAsked(reason === "residuals")
    setActionAsked(typeof reason === "object" ? reason : undefined)
  }, [request])
  // The source this run moves, and what it moves: the quote, or a live balance moved whole.
  const executing = residuals.find(
    (r) => !!source && r.tuple.portal.toLowerCase() === source.portal.toLowerCase(),
  )
  const moving =
    (executing && (metadataFlow ? quoteOf(executing)?.movable : migratable?.balance)) ?? 0n
  // A frozen source's run goes to the bell once approved. A live source withdraws each later batch
  // when it reaches it, and an externally funded run waits on the user's transfer: both stay here.
  // With nothing to move from, the user funds the upgrade themselves.
  const external = !!source && source.portal.toLowerCase() === current?.portal.toLowerCase()
  // What moves after an externally funded registration update.
  const externalFollowers = external ? fundsOnly.map((r) => r.tuple) : []
  const handsOff =
    metadataFlow && (!!executing?.frozen || planSourceState(metadataRecord) === "frozen")
  // What a fresh run's batches pay, and the approvals they ask for. A resumed run keeps the
  // selections it saved, which the quote can't see, so it shows what its start was quoted.
  const upgradeSources =
    handsOff && !external && source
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
      : source
      ? [source]
      : []
  const sourceQuote = !(resumeSource && metadataRecord) && executing && quoteOf(executing)
  const singleSummary: MetadataMigrationSummary | undefined =
    sourceQuote && sourceQuote.fees !== undefined && sourceQuote.approvals !== undefined
      ? { fees: valueOf(executing!, sourceQuote.fees).toString(), approvals: sourceQuote.approvals }
      : undefined
  const queueQuotes = upgradeSources
    .map((tuple) =>
      residuals.find((r) => r.tuple.portal.toLowerCase() === tuple.portal.toLowerCase()),
    )
    .map((r) => r && { r, quote: quoteOf(r) })
  const quotedSummary =
    upgradeSources.length > 1 &&
    queueQuotes.every(
      (entry) => entry?.quote?.approvals !== undefined && entry.quote.fees !== undefined,
    )
      ? {
          fees: queueQuotes
            .reduce((total, entry) => total + valueOf(entry!.r, entry!.quote!.fees!), 0n)
            .toString(),
          approvals: queueQuotes.reduce((total, entry) => total + entry!.quote!.approvals!, 0),
        }
      : singleSummary
  const summary =
    upgradeSources.length === 1 && resumeSource && metadataRecord
      ? metadataRecord.summary
      : quotedSummary
  // Each account holds what will land, less its fees, dust and deposits waiting on the old network.
  const lost = { main: 0n, savings: 0n }
  for (const r of residuals) {
    const q = quoteOf(r)
    if (q) {
      const account = destinationOf(r.tuple) === current ? "main" : "savings"
      lost[account] += valueOf(r, (q.fees ?? 0n) + q.stranded + q.waiting)
    }
  }
  const landing =
    balanceKnown && !oldHoldings.pending
      ? parseUnits(walletBalance, DEFAULT_DECIMALS) + oldHoldings.recordedMain - lost.main
      : undefined
  const heldMain = landing !== undefined && landing < 0n ? 0n : landing
  const savingsLanding =
    oldHoldings.recordedSavings > 0n && !oldHoldings.pending && savings.position
      ? savings.position.value + oldHoldings.recordedSavings - lost.savings
      : undefined
  const heldSavings = savingsLanding !== undefined && savingsLanding < 0n ? 0n : savingsLanding
  // A fresh start takes the lock at that figure, so it waits until the figure is known.
  const figurePending =
    metadataFlow &&
    !(resumeSource && metadataRecord) &&
    (heldMain === undefined || (oldHoldings.recordedSavings > 0n && heldSavings === undefined))
  const movingValue =
    upgradeSources.length > 1
      ? queueQuotes.reduce(
          (total, entry) => total + (entry?.quote ? valueOf(entry.r, entry.quote.movable) : 0n),
          0n,
        )
      : executing
      ? valueOf(executing, moving)
      : 0n
  const amount = movingValue > 0n ? usd(dollars(movingValue)) : ""
  // Read per deployment pair; a failed read shows no fee and blocks nothing.
  const fee = useQuery({
    queryKey: ["migration-fee", current?.portal, migratable?.tuple.portal],
    queryFn: () => loadMigrationFee(current!, migratable!.tuple),
    enabled: !!migratable && !!current && !metadataFlow,
    staleTime: Infinity,
    retry: false,
  })
  const quote =
    migratable && fee.data
      ? migrationAmounts({
          amount: formatUnits(migratable.balance, DEFAULT_DECIMALS),
          rawAmount: migratable.balance.toString(),
          tokenDecimals: DEFAULT_DECIMALS,
          ...fee.data,
        })
      : undefined
  const feeValue = (display: string | undefined) =>
    fee.isPending ? "…" : display ? `~${usd(Number(display))}` : undefined

  // What this run won't move: "Also there", and the notification. Residuals with nothing to do (a
  // deposit in transit, a paylink still in its claim window) are a notification, not a boot modal:
  // the modal asks only for an action.
  const stuck = residuals.flatMap((r) =>
    residualItems(r, {
      metadataFlow,
      quote: quoteOf(r),
      executing:
        r === executing ||
        followed(r) ||
        externalFollowers.includes(r.tuple) ||
        (upgradeSources.length > 1 &&
          upgradeSources.some(
            (tuple) => tuple.portal.toLowerCase() === r.tuple.portal.toLowerCase(),
          )),
      value: (amount) => valueOf(r, amount),
    }),
  )
  const notes = stuck.map(itemNote)
  const description = notes.join(" · ")
  // Only a complete scan judges the row; an incomplete one leaves it as it is.
  const scanComplete = scanned && !scanFailed && !checkingMovable && !chainTimeUnknown
  useEffect(() => {
    if (!scanComplete) return
    void (async () => {
      const store = AppNotificationStore.get(webStorage)
      await store.load()
      if (!description) return store.remove(RESIDUALS_NOTIFICATION_ID)
      const known = store.get(RESIDUALS_NOTIFICATION_ID)
      // Unchanged notes keep their timestamp, so a row the user dismissed stays dismissed.
      await store.upsert({
        id: RESIDUALS_NOTIFICATION_ID,
        sourceId: RESIDUALS_NOTIFICATION_ID,
        producer: "migration",
        domain: "migration",
        title: "Funds on an old version",
        description,
        timestampMs: known?.description === description ? known.timestampMs : Date.now(),
        systemIcon: "clock.arrow.circlepath",
        severity: "info",
        target: { type: "migration.residuals" },
      })
    })().catch(console.warn)
  }, [scanComplete, description])

  // The run the dialog shows goes on without the user, from before its saved record is read.
  const sourceFollowed = !!source && (following.get(source.portal.toLowerCase()) ?? 0) > 0
  // A stopped or interrupted upgrade waits for the user: the bell keeps it until the run moves on.
  const waiting =
    !runActive &&
    !sourceFollowed &&
    !!resumeSource &&
    metadataRecord &&
    !SENT.has(metadataRecord.phase)
      ? metadataRecord.phase
      : undefined
  // A run the boot follows to the end, with no dialog.
  const followingRun = [...following.values()].some((n) => n > 0)
  // The account's registration is current but not active yet, and nothing here is running it.
  const finishing = askRegisteredHere && registeredHere === false
  // Every check answered, and none found anything to do.
  // A probe that read nothing (a sign-out mid-check) settles nothing.
  const settled =
    probed &&
    nothingToMove &&
    fundsOnly.length === 0 &&
    (!metadataFlow ||
      (registrationOnly === false &&
        !railUnread &&
        (!askRegisteredHere || registeredHere === true)))
  const state: UpgradeState = runActive
    ? "running"
    : // A run that waits for the user shows over another source's followed run, as a follower
    // that stopped after an externally funded update does.
    waiting
    ? "stopped"
    : followingRun
    ? "running"
    : // An unread run, registration or holdings is never offered over; an unread residual can wait.
    checkFailed || holdingsMissing
    ? "failed"
    : // A movable source waits until the saved runs are read, so no run is started over one.
    source && (recordChecked || resumeSource)
    ? "offered"
    : scanFailed
    ? "failed"
    : finishing
    ? "finishing"
    : settled
    ? "none"
    : "checking"
  // A stop while the run is going is one it is trying again: the user sees only the one it ends on.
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
  // The metadata flow is what registers the account on this version.
  const registration = metadataFlow && (!!source || finishing)
  // A frozen run's operation keeps the tab, as the bell says; a run without one, until sent.
  const keepOpen =
    metadataFlow &&
    runActive &&
    (handsOff ? losesTransaction : !SENT.has(metadataRecord?.phase ?? ""))
  useEffect(
    () =>
      setUpgradeStatus({
        state,
        phase: runPhase,
        registration,
        external: external || undefined,
        keepOpen: keepOpen || undefined,
      }),
    [state, runPhase, registration, external, keepOpen],
  )
  useEffect(() => () => setUpgradeStatus({ state: "checking", registration: false }), [])
  // Fully upgraded here: Home shows the live balance again.
  const [releaseRetries, setReleaseRetries] = useState(0)
  useEffect(() => {
    if (state !== "none" || !obsidionAccount) return
    let timer: ReturnType<typeof setTimeout> | undefined
    releaseUpgradeLock(obsidionAccount.getAddress().toString()).catch((error) => {
      console.warn("[migration] upgrade lock release failed:", error)
      timer = setTimeout(() => setReleaseRetries((n) => n + 1), LOCK_RETRY_MS)
    })
    return () => clearTimeout(timer)
  }, [state, obsidionAccount, releaseRetries])
  // A held action goes ahead once the gate would let a press through now.
  const lock = useUpgradeLock(obsidionAccount?.getAddress().toString())
  const cleared = !upgradeVerdict({
    upgrade: state,
    current: lock.state === "released",
    locked: lock.state === "held",
    lockChecked: lock.checked,
  })
  useEffect(() => {
    if (!requested || !cleared || !actionAsked?.then) return
    const run = actionAsked.then
    setRequested(false)
    setActionAsked(undefined)
    run()
  }, [requested, cleared, actionAsked])

  const movedOn =
    runActive ||
    recordChecked ||
    (probed && !scanned) ||
    SENT.has(metadataRecord?.phase ?? "preparing")
  const needsYou = waiting ?? (state === "failed" ? "failed" : undefined)
  useEffect(() => {
    void (async () => {
      const store = AppNotificationStore.get(webStorage)
      await store.load()
      if (!needsYou) {
        if (movedOn && store.get(RUN_NOTIFICATION_ID)) await store.remove(RUN_NOTIFICATION_ID)
        return
      }
      const description =
        needsYou === "failed"
          ? "We couldn't check your old funds. Open it to try again."
          : needsYou === "needsApproval"
          ? "Your upgrade needs another approval. Open it to continue."
          : needsYou === "needsAttention"
          ? "Your upgrade stopped. Open it to see why and continue."
          : "Your upgrade is paused. Open it to continue."
      const known = store.get(RUN_NOTIFICATION_ID)
      await store.upsert({
        id: RUN_NOTIFICATION_ID,
        sourceId: RUN_NOTIFICATION_ID,
        producer: "migration",
        domain: "migration",
        title: "Your upgrade needs you",
        description,
        timestampMs: known?.description === description ? known.timestampMs : Date.now(),
        systemIcon: "exclamationmark.circle",
        severity: needsYou === "needsAttention" || needsYou === "failed" ? "error" : "info",
        target: { type: "migration.run" },
      })
    })().catch(console.warn)
  }, [needsYou, movedOn])

  // Past the hand-off the migration outlives the modal: its activity rows and the bell report it.
  const left = useRef(false)
  const onLeave = useCallback(() => {
    left.current = true
    setHandedOff(true)
    setRequested(false)
  }, [])

  type QueueJob = MigrationQueueJob & { tuple: OxideEnvTuple }
  /** One frozen source of a queued run: it moves only funds, through its migration executor. */
  const queueJob = async (tuple: OxideEnvTuple, signal: AbortSignal): Promise<QueueJob> => {
    const destination = destinationOf(tuple)!
    const session = await createWebMetadataMigrationQuietly(
      {
        wallet: obsidionWallet!,
        account: obsidionAccount!,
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
        recoveryOnly: true,
      },
      signal,
    )
    await session.controller.load()
    const residual = residuals.find(
      (r) => r.tuple.portal.toLowerCase() === tuple.portal.toLowerCase(),
    )
    const quote = residual && quoteOf(residual)
    return {
      tuple,
      controller: session.controller,
      summary:
        quote?.fees !== undefined && quote.approvals !== undefined
          ? { fees: valueOf(residual!, quote.fees).toString(), approvals: quote.approvals }
          : undefined,
      onProgress: fundingProgress(session, signal, setFunding),
    }
  }

  /**
   * Moves the funds of the sources that follow an externally funded registration update. The
   * dialog keeps showing the update's deposit while they run. A follower that stops for the user
   * becomes the run the dialog and the bell show, so "Continue" or a reload resumes it.
   *
   * Only the prepare pass is a user flow. The send pass waits for the registration run's
   * sponsorship, which a background step sends, so it sends each transaction as its own background
   * operation. The bell lists the whole upgrade as one operation.
   */
  const moveFollowers = async (tuples: OxideEnvTuple[], signal: AbortSignal) => {
    const jobs: QueueJob[] = []
    for (const tuple of tuples) jobs.push(await queueJob(tuple, signal))
    let last: { job: QueueJob; record: MetadataMigrationRecord | null } | undefined
    await runGatedMigrationQueue(
      { operationId: `migration_${crypto.randomUUID()}`, flow: "migration", summary: "Upgrade" },
      jobs,
      {
        signal,
        onPrepared: () => {},
        onActive: () => () => {},
        onRecord: (job, record) => {
          last = { job, record }
        },
        onArriving: (job) => followRun.current(job.tuple, false),
        onEnd: (sent) => {
          if (sent) return
          if (last?.record && !signal.aborted) {
            setResumeSource(last.job.tuple)
            setMetadataRecord(last.record)
          }
          throw new UpgradeStopped("Upgrade stopped before every source was sent")
        },
      },
    )
  }

  const onMigrate = async () => {
    if (migrationRun.current || sourceFollowed || figurePending) return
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
    // Read at the press: the scan after the update's bootstrap may change them.
    const followers = externalFollowers
    migrationRun.current = run
    setMigrating(true)
    setRunActive(true)
    setPrepared(false)
    setHandedOff(false)
    left.current = false
    try {
      if (metadataFlow) {
        const address = obsidionAccount.getAddress().toString()
        await acquireUpgradeLock(address, heldMain, heldSavings)
        if (upgradeSources.length > 1) {
          const jobs: QueueJob[] = []
          for (const tuple of upgradeSources) jobs.push(await queueJob(tuple, run.signal))
          try {
            // Only the prepare pass is a user flow; each send is its own background operation.
            let approved = false
            const sent = await runGatedMigrationQueue(
              {
                operationId: `migration_${crypto.randomUUID()}`,
                flow: "migration",
                summary: "Upgrade",
              },
              jobs,
              {
                signal: run.signal,
                onPrepared: () => {
                  approved = true
                  setPrepared(true)
                },
                onRecord: (_job, record) => {
                  if (!run.signal.aborted) setMetadataRecord(record)
                },
                onActive: (job) => {
                  // Until every source is approved, a retry starts again from the first source.
                  setResumeSource((approved ? job : jobs[0]!).tuple)
                  return job.controller.subscribe(() => {
                    if (!run.signal.aborted) setMetadataRecord(job.controller.getSnapshot())
                  })
                },
                onArriving: (job) => followRun.current(job.tuple, false),
                onEnd: (sent) => {
                  if (!sent)
                    throw new UpgradeStopped("Upgrade stopped before every source was sent")
                },
              },
            )
            if (sent) {
              setResumeSource(null)
              setMetadataRecord(null)
            }
          } finally {
            await refresh()
          }
          return
        }
        const destination = destinationOf(source)!
        const session = await createWebMetadataMigrationQuietly(
          {
            wallet: obsidionWallet,
            account: obsidionAccount,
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
            // A funds-only source prepares only ordinary deposits, whatever registration it finds.
            ...(handsOff ? { recoveryOnly: true } : {}),
          },
          run.signal,
        )
        const unsubscribe = session.controller.subscribe(() => {
          if (!run.signal.aborted) setMetadataRecord(session.controller.getSnapshot())
        })
        try {
          await session.controller.load()
          setResumeSource(source)
          const progress = {
            signal: run.signal,
            summary: quotedSummary,
            onProgress: fundingProgress(session, run.signal, setFunding),
          }
          const sent = !handsOff
            ? await runUserFlow(() =>
                runMetadataMigration(session.controller, {
                  ...progress,
                  until: external ? unattended : undefined,
                }),
              )
            : await runListedOperation(
                {
                  operationId: `migration_${crypto.randomUUID()}`,
                  flow: "migration",
                  summary: migrationSummary(formatUnits(moving, DEFAULT_DECIMALS)),
                },
                async () => {
                  const stopped = (record: MetadataMigrationRecord | null) => {
                    if (run.signal.aborted) throw new Error("Cancelled")
                    if (record?.phase === "needsAttention" || record?.phase === "needsApproval") {
                      console.warn("[migration] stopped:", record.error)
                      throw new UpgradeStopped(record.error)
                    }
                  }
                  // The user's own pass asks for the approvals and builds the proofs. It sends
                  // nothing, and it ends before the send pass starts.
                  const prepared = await runUserFlow(() =>
                    runMetadataMigration(session.controller, {
                      ...progress,
                      prepareOnly: true,
                      retry: true,
                      onPrepared: () => setPrepared(true),
                    }),
                  )
                  // As in a queue, a stop while preparing is the user's: nothing was sent.
                  stopped(prepared)
                  if (!prepared) return prepared
                  // The send pass can wait for the subsidy or for the registration run's
                  // sponsorship. Thus it is not a user flow, and each send is a background step.
                  const record = await runMetadataMigration(session.controller, {
                    ...progress,
                    retry: true,
                    prompts: false,
                    untilArriving: true,
                    exclusive: backgroundSend,
                    onPrepared: () => setPrepared(true),
                  })
                  stopped(record)
                  return record
                },
              )
          // The rest follows from chain evidence, with no prompt. Only a late batch is sent again.
          const record =
            sent?.phase === "arriving"
              ? await runMetadataMigration(session.controller, {
                  signal: run.signal,
                  observeOnly: true,
                  exclusive: backgroundSend,
                })
              : sent
          if (run.signal.aborted) return
          if (external && record && unattended(record)) {
            followRun.current(source, true)
            if (followers.length) await moveFollowers(followers, run.signal)
          }
          if (record?.phase === "done") {
            setResumeSource(null)
            await loadAssets()
          }
        } finally {
          unsubscribe()
          // The run is over: the dialog shows how it stopped while the scan after it runs.
          if (migrationRun.current === run) migrationRun.current = undefined
          setRunActive(false)
          // The run moved funds the old quote counted.
          setChecked(undefined)
          rescans.current++
          try {
            await refresh()
          } finally {
            rescans.current--
          }
        }
        return
      }
      if (!migratable) return
      await runIntraRollupMigration({
        wallet: obsidionWallet,
        account: obsidionAccount,
        contractService,
        toTokenService: tokenService,
        historic: source,
        current,
        summary: migrationSummary(formatUnits(migratable.balance, DEFAULT_DECIMALS)),
      })
      setRequested(false)
      await loadAssets()
      await refresh()
    } catch (error) {
      // Back to the prompt: a closed passkey prompt or a cancel is the user's own no, and a stopped
      // upgrade says why itself; anything else is shown.
      if (
        !left.current &&
        !run.signal.aborted &&
        !isFlowCancelled(error) &&
        !(error instanceof UpgradeStopped)
      ) {
        showReportableError(error, "migration:intra-rollup")
      }
    } finally {
      if (migrationRun.current === run) migrationRun.current = undefined
      // Unless a press during the scan after this run started another.
      if (!migrationRun.current) {
        setRunActive(false)
        setChecked(undefined)
      }
      if (!migrationRun.current && !rescans.current) setMigrating(false)
    }
  }

  // Read when the deposit screen asks for the address, so it starts the current run.
  const onMigrateRef = useRef(onMigrate)
  onMigrateRef.current = onMigrate
  // Where an externally funded run's deposit goes, once its bootstrap is sent and until it is swept:
  // nothing would publish the address before, and anything sent after strands there.
  const swept = !!metadataRecord?.swept
  const upgradeAddress = useMemo<ShownAddress | undefined>(
    () =>
      external && funding?.external && metadataRecord?.bootstrapTx && !swept
        ? {
            address: funding.address,
            name: loadWalletIdentity()?.handle ?? "",
            publishing: metadataRecord.bootstrapStatus !== "included",
          }
        : undefined,
    [
      external,
      funding?.external,
      funding?.address,
      metadataRecord?.bootstrapTx,
      metadataRecord?.bootstrapStatus,
      swept,
    ],
  )
  // Once the deposit is in, or the run waits for the user, the dialog says where it stands.
  useEffect(() => {
    if (swept || waiting) setDepositing(false)
  }, [swept, waiting])
  const depositTerms = funding ?? terms
  // The deposit screen's target: the run makes the address, and its sweep takes the update's fee.
  // Nothing under the general $1 minimum is asked for.
  const upgradeTarget = useMemo<DepositTarget | undefined>(() => {
    if (!external) return undefined
    const floor = depositTerms?.minimumAmount
    const dollar = depositTerms && 10n ** BigInt(depositTerms.decimals)
    return {
      kind: "upgrade",
      address: upgradeAddress,
      create: () => void onMigrateRef.current(),
      creating: runActive && !upgradeAddress,
      creatingNote: depositToUpgradeCopy.creating,
      fee: depositTerms?.fee,
      floor,
      ask:
        floor !== undefined && dollar !== undefined ? (floor > dollar ? floor : dollar) : undefined,
      // Seeded on the rail the same as a registration address (createWebMetadataMigration.ts's
      // seedFunding); the rail's own cadence picks funding up from there.
      onFunded: () => {},
      onShown: () => {},
    }
  }, [external, upgradeAddress, runActive, depositTerms])
  const depositMinimum =
    upgradeTarget?.ask !== undefined && depositTerms
      ? formatDepositDue(upgradeTarget.ask, depositTerms.decimals).replace(/\.00$/, "")
      : undefined

  if (repointed && !repointDismissed && !losesTransaction) {
    return (
      <Modal
        variant="bare"
        label="New version"
        className="ww-modal--create ww-logout"
        onClose={() => setRepointDismissed(true)}
      >
        <div data-testid="migration-repoint-modal" className="ww-migration">
          <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
            A new version of zk.money is live
          </GradientText>
          <p className="ww-logout__body">Reload to upgrade to it.</p>
          <div className="ww-logout__actions">
            <PrimaryGradientButton
              title="Later"
              buttonStyle="dark"
              onClick={() => setRepointDismissed(true)}
            />
            <PrimaryGradientButton title="Reload" onClick={() => void reloadPage()} />
          </div>
        </div>
      </Modal>
    )
  }

  if (!requested) return null
  const offer = !!source && (state === "offered" || state === "running" || state === "stopped")
  // With nothing to offer or follow, or when the residuals row asked, the dialog lists what is left.
  // An action held while the check runs waits in the sheet rather than in the list.
  const holding = !!actionAsked && state === "checking"
  const listing =
    !offer &&
    !holding &&
    (state === "none" || state === "checking" || (residualsAsked && state !== "failed"))
  const retryChecks = () => {
    setCheckFailed(false)
    setChecks((n) => n + 1)
  }

  const close = () => {
    // Before the hand-off a close cancels the run; after it, the run goes on without the dialog.
    if (!left.current) migrationRun.current?.abort()
    setRequested(false)
    setResidualsAsked(false)
    setActionAsked(undefined)
    setDepositing(false)
  }
  if (depositing && upgradeTarget)
    return (
      <DepositScreen
        onClose={close}
        target={upgradeTarget}
        title={depositToUpgradeCopy.depositTitle}
      />
    )
  if (listing) {
    return (
      <Modal
        variant="bare"
        label="Funds on an old version"
        className="ww-modal--create"
        onClose={close}
      >
        <div data-testid="migration-residuals-modal" className="ww-migration">
          <div className="ww-modal__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
          </div>
          <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
            Funds on an old version
          </GradientText>
          {stuck.length > 0 && (
            <ul className="ww-migration__residuals">
              {stuck.map((item, i) => (
                <li key={i}>{itemLine(item)}</li>
              ))}
            </ul>
          )}
          {!scanComplete ? (
            <p className="ww-migration__lead">Still checking your funds on an old version.</p>
          ) : (
            !stuck.length && (
              <p className="ww-migration__lead">Nothing is left on an old version.</p>
            )
          )}
          <PrimaryGradientButton
            title="Try again"
            isDisabled={refreshing}
            onClick={() => void refresh()}
          />
          <button type="button" className="zkm-btn-reset ww-migration__later" onClick={close}>
            Close
          </button>
        </div>
      </Modal>
    )
  }
  const phase = metadataRecord && !retrying ? upgradePhaseText(metadataRecord) : undefined
  const title = actionAsked ? actionUpgradeTitle[actionAsked.action] : offerCopy.title
  const working = runActive && !handedOff && (handsOff || !metadataFlow)
  const approvals = metadataRecord?.approvals
  return (
    <Modal
      variant="bare"
      label="Upgrade zk.money"
      className="ww-modal--create"
      onClose={working && !metadataFlow ? undefined : close}
    >
      <div data-testid="migration-detected-modal" className="ww-migration">
        {working && metadataFlow ? (
          <OperationHandOff
            until="prepared"
            prepared={prepared}
            onLeave={onLeave}
            renderWorking={(beat, _label, hint) => (
              <>
                <PayWorking beat={beat} hint={hint} onCancel={close} warn={false} />
                {approvals && approvals.approved < approvals.total && (
                  <p className="ww-migration__note">
                    Approve {approvals.approved + 1} of {approvals.total}
                  </p>
                )}
                <UpgradeKeepOpen />
              </>
            )}
          />
        ) : working ? (
          <OperationHandOff onLeave={onLeave} />
        ) : (
          <>
            <div className="ww-modal__close">
              <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
            </div>
            {offer && external ? (
              <>
                <UpgradeIntro
                  title={depositToUpgradeCopy.title}
                  lead={
                    externalFollowers.length
                      ? depositToUpgradeCopy.fundsLead(depositMinimum)
                      : depositToUpgradeCopy.lead(depositMinimum)
                  }
                />
                <UpgradeFee label={depositToUpgradeCopy.fees}>
                  {depositToUpgradeCopy.tip}
                </UpgradeFee>
              </>
            ) : offer ? (
              <UpgradeIntro
                title={title}
                lead={metadataFlow ? offerCopy.lead : offerCopy.liveLead}
              />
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
                  Couldn't check your old funds
                </GradientText>
                <p className="ww-migration__lead">
                  Some funds on an old version could not be checked. Try again to see them.
                </p>
              </>
            )}
            {/* A frozen source moves through its migration executor with no fee: the sheet
                counts only the approvals, one for each batch of the account's own funds. */}
            {offer && metadataFlow && summary && (
              <div className="ww-pay__summary">
                <ConfirmationSheetDetailRow label="Approvals" value={String(summary.approvals)} />
              </div>
            )}
            {offer && migratable && !metadataFlow && (
              <div className="ww-pay__summary">
                {amount && <ConfirmationSheetDetailRow label="Amount" value={amount} />}
                {!fee.isError && (
                  <>
                    <ConfirmationSheetDetailRow
                      label="Old version fee"
                      value={feeValue(quote?.exitFeeDisplay)}
                    />
                    <ConfirmationSheetDetailRow
                      label="New version fee"
                      value={feeValue(quote?.arrivalFeeDisplay)}
                    />
                    <ConfirmationSheetDetailRow
                      label="You'll receive"
                      value={feeValue(quote?.netDisplay)}
                    />
                  </>
                )}
                <ConfirmationSheetDetailRow label="Takes" value="About an hour, hands-off" />
              </div>
            )}
            {(keepOpen || (metadataFlow && !runActive && offer && !external)) && (
              <UpgradeKeepOpen />
            )}
            {phase && <p className="ww-migration__note">{phase}</p>}
            {metadataRecord?.error && !retrying && (
              <p className="ww-migration__note" role="alert">
                {upgradeStopText(metadataRecord)}
              </p>
            )}
            {offer && (migratable || (metadataFlow && !external)) && notes.length > 0 && (
              <p className="ww-migration__note">Also there: {notes.join(" · ")}.</p>
            )}
            {pendingWithdrawals > 0 && (
              <p className="ww-migration__note" data-testid="migration-pending-withdrawals">
                {pendingWithdrawals} withdrawal(s) in progress are unaffected.
              </p>
            )}
            {offer && external && !waiting && !swept ? (
              <PrimaryGradientButton
                title={figurePending ? "Checking balances…" : depositToUpgradeCopy.button}
                isDisabled={figurePending}
                onClick={() => setDepositing(true)}
              />
            ) : offer ? (
              <PrimaryGradientButton
                title={
                  runActive || sourceFollowed
                    ? "Upgrading…"
                    : busy
                    ? busyLabel
                    : figurePending
                    ? "Checking balances…"
                    : resumeSource && metadataRecord
                    ? continueLabel(metadataRecord)
                    : "Upgrade now"
                }
                isDisabled={busy || runActive || sourceFollowed || figurePending}
                onClick={() => void onMigrate()}
              />
            ) : (
              state === "failed" && (
                <PrimaryGradientButton
                  title="Try again"
                  isDisabled={refreshing}
                  onClick={() => (checkFailed ? retryChecks() : void refresh())}
                />
              )
            )}
            <button type="button" className="zkm-btn-reset ww-migration__later" onClick={close}>
              {runActive || sourceFollowed || !offer ? "Close" : "Maybe later"}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}

/** The upgrade's fee as a pill, and why it is charged behind a press (Figma 12725:37307). */
function UpgradeFee({ label, children }: { label: string; children: string }) {
  return (
    <TipRow
      className="ww-migration__fee"
      testId="upgrade-fee"
      mark={
        <img className="ww-migration__fee-mark" src={questionMark} alt="" width={12} height={12} />
      }
      label={label}
    >
      {children}
    </TipRow>
  )
}

/**
 * What is left of an externally funded run, whose source is this version, needs no user once its
 * consent is signed and its bootstrap sent, unless it stopped for the user. No other run is left to
 * itself: an old version's recovery may withdraw, which asks a passkey.
 */
function unattended(record: MetadataMigrationRecord): boolean {
  return (
    !!record.bootstrapTx &&
    record.phase !== "needsApproval" &&
    (record.phase !== "needsAttention" || retryableStop(record))
  )
}

/**
 * Reads where an externally funded run's funds go, once per plan. Display only: a failed read never
 * stops the run, and the next pass reads again.
 */
function fundingProgress(
  session: Awaited<ReturnType<typeof createWebMetadataMigration>>,
  signal: AbortSignal,
  show: (funding: Awaited<ReturnType<MetadataMigrationService["funding"]>>) => void,
): () => Promise<void> {
  let shownPlan: string | undefined
  return async () => {
    const plan = session.controller.getSnapshot()?.plan
    if (!plan || plan === shownPlan) return
    try {
      const funding = await session.service.funding(plan)
      if (!signal.aborted) show(funding)
      shownPlan = plan
    } catch (error) {
      console.warn("[migration] funding read failed:", error)
    }
  }
}

/** Every batch is sent: what is left needs no tab and no user. */
const SENT: ReadonlySet<string> = new Set(["arriving", "done"])

/** The source state a saved plan was prepared against; read while rendering, so it never throws. */
function planSourceState(record: MetadataMigrationRecord | null): string | undefined {
  try {
    const plan = record?.plan && (JSON.parse(record.plan) as { sourceState?: string })
    return plan ? plan.sourceState : undefined
  } catch {
    return undefined
  }
}

/** A source still taking transactions. The metadata flow neither reads nor moves one without a run. */
function liveSource(r: HistoricResidualSummary): boolean {
  return !r.frozen && !r.incomplete
}

/** Funds a source's first batch could move: a balance, or a frozen source's unclaimed deposits. */
function holdsFunds(r: HistoricResidualSummary): boolean {
  return r.balance > 0n || (r.frozen && r.sweptDeposits > 0)
}

/** Funds Home counts on a source: what a batch could move, and deposits still waiting to. */
function holdsBalance(r: HistoricResidualSummary): boolean {
  return holdsFunds(r) || (r.frozen && r.waitingDeposits > 0)
}

/** One kind of fund left on a retired version; `amount` in dollars when known. */
type ResidualItem =
  | { kind: "balance"; amount: number; stranded: "small" | "frozen" }
  | { kind: "other"; amount: number }
  /** A waiting source's balance, when it has one, and its unclaimed deposits, which wait with it. */
  | { kind: "awaiting" | "awaitingFeature"; amount?: number; deposits: number }
  | { kind: "unclaimed" | "transit" | "waiting" | "link"; count: number; amount?: number }
  | { kind: "locked"; count: number; amount?: number; until: string }

const dollars = (amount: bigint) => Number(formatUnits(amount, DEFAULT_DECIMALS))
// Dust under a cent still counts: never show it as nothing.
const money = (amount: number) => (amount > 0 && amount < 0.005 ? "<$0.01" : usd(amount))

/** A payment link's amount is its row's; one without a known amount leaves the total unknown. */
function linkTotal(rows: HistoricResidualSummary["paylinkCandidates"]): number | undefined {
  if (rows.some((row) => !row.token || row.token.hasUnknownAmount)) return undefined
  return rows.reduce((sum, row) => sum + row.token!.amount, 0)
}

/**
 * What a residual holds that a run won't move now, kind by kind. A quoted source shows what no batch
 * affords, and, unless the run takes it (`executing`), what it moves later. A quote counts a frozen
 * source's swept deposits. A live balance counts only the swept deposits stored in this PXE, so with
 * no balance none of them is in it.
 */
function residualItems(
  r: HistoricResidualSummary,
  v: {
    metadataFlow: boolean
    quote?: MigrationSourceQuote
    executing: boolean
    /** A source amount in DAI. */
    value: (amount: bigint) => bigint
  },
): ResidualItem[] {
  const items: ResidualItem[] = []
  const awaiting = r.awaitingFreeze ? "awaiting" : r.awaitingFeature ? "awaitingFeature" : undefined
  if (awaiting) {
    if (r.balance > 0n || r.sweptDeposits > 0)
      items.push({
        kind: awaiting,
        amount: r.balance > 0n ? dollars(v.value(r.balance)) : undefined,
        deposits: r.sweptDeposits,
      })
  } else if (v.quote) {
    if (!v.executing && v.quote.movable > 0n)
      items.push({ kind: "other", amount: dollars(v.value(v.quote.movable)) })
    if (v.quote.stranded > 0n)
      items.push({ kind: "balance", amount: dollars(v.value(v.quote.stranded)), stranded: "small" })
  } else if (r.balance > 0n && r.frozen) {
    const stranded = v.metadataFlow ? "small" : "frozen"
    items.push({ kind: "balance", amount: dollars(v.value(r.balance)), stranded })
  } else if (r.balance > 0n && !v.executing) {
    items.push({ kind: "other", amount: dollars(v.value(r.balance)) })
  }
  if (r.sweptDeposits > 0 && !awaiting && (r.frozen ? !v.quote : r.balance === 0n))
    items.push({ kind: "unclaimed", count: r.sweptDeposits })
  if (r.inTransitDeposits > 0) {
    const amount = r.inTransitAmount > 0n ? dollars(v.value(r.inTransitAmount)) : undefined
    items.push({ kind: "transit", count: r.inTransitDeposits, amount })
  }
  // A quote reads the Inbox later than the scan did, so a quoted source's waiting is its quote's.
  const waiting = v.quote ? v.quote.waiting : r.waitingAmount
  if (r.waitingDeposits > 0 && (!v.quote || waiting > 0n)) {
    const amount = waiting > 0n ? dollars(v.value(waiting)) : undefined
    items.push({ kind: "waiting", count: r.waitingDeposits, amount })
  }
  // With the chain clock unread, a still-escrowed link is neither refundable nor locked yet.
  const open = r.paylinkCandidates.filter((row) => !r.lockedPaylinks.includes(row))
  if (open.length > 0) items.push({ kind: "link", count: open.length, amount: linkTotal(open) })
  if (r.lockedPaylinks.length > 0) {
    items.push({
      kind: "locked",
      count: r.lockedPaylinks.length,
      amount: linkTotal(r.lockedPaylinks),
      until: lockedUntilLabel(r.lockedPaylinks),
    })
  }
  return items
}

/** A few words each, for the bell and "Also there". */
function itemNote(item: ResidualItem): string {
  const sum = item.amount === undefined ? undefined : money(item.amount)
  switch (item.kind) {
    case "balance":
      return item.stranded === "small" ? `${sum} too small to move` : `${sum} on a frozen version`
    case "other":
      return `${sum} on another old version`
    case "awaiting":
    case "awaitingFeature": {
      const held = [sum, item.deposits ? `${item.deposits} unclaimed deposit(s)` : undefined]
      const once =
        item.kind === "awaiting" ? "once that version freezes" : "once the new version is ready"
      return `${held.filter(Boolean).join(" and ")} on the old version. You can upgrade ${
        item.deposits ? "them" : "it"
      } ${once}.`
    }
    case "unclaimed":
      return sum ? `${sum} in unclaimed deposits` : `${item.count} unclaimed deposit(s)`
    case "transit":
      return sum ? `${sum} in transit` : `${item.count} deposit(s) in transit`
    case "waiting":
      return sum
        ? `${sum} waiting on the old network`
        : `${item.count} deposit(s) waiting on the old network`
    case "link":
      return sum ? `${sum} in open paylink(s)` : `${item.count} open paylink(s)`
    case "locked":
      return `${sum ? `${sum} in` : item.count} paylink(s) locked until ${item.until}`
  }
}

const deposits = (n: number) => (n === 1 ? "A deposit" : `${n} deposits`)
const links = (n: number) => (n === 1 ? "a payment link" : `${n} payment links`)

/** Why each kind is still there, for the dialog's list. */
function itemLine(item: ResidualItem): string {
  const one = "count" in item && item.count === 1
  const sum = item.amount === undefined ? undefined : money(item.amount)
  switch (item.kind) {
    case "balance":
      return `${sum} can't be moved now`
    case "other":
      return `${sum} is on another old version`
    case "awaiting":
    case "awaitingFeature": {
      const unclaimed =
        item.deposits === 1 ? "an unclaimed deposit" : `${item.deposits} unclaimed deposits`
      const held = sum
        ? `${sum}${item.deposits ? ` and ${unclaimed}` : ""}`
        : unclaimed.replace(/^an/, "An")
      const once =
        item.kind === "awaiting" ? "once that version freezes" : "once the new version is ready"
      const one = sum ? !item.deposits : item.deposits === 1
      return `${held} ${one ? "is" : "are"} on the old version and can upgrade ${once}`
    }
    case "unclaimed":
      return sum
        ? `${sum} in unclaimed deposits can't be moved now`
        : `${one ? "An unclaimed deposit" : `${item.count} unclaimed deposits`} can't be moved now`
    case "transit":
      return `${sum ?? deposits(item.count)} in transit: the old network hasn't credited ${
        one ? "it" : "them"
      } yet`
    case "waiting":
      return `${sum ?? deposits(item.count)} waiting: Ethereum hasn't finalized ${
        one ? "it" : "them"
      } yet`
    case "link":
      return sum
        ? `${sum} is still in ${links(item.count)} on the old version`
        : `Funds are still in ${links(item.count)} on the old version`
    case "locked":
      return sum
        ? `${sum} in ${links(item.count)} locked until ${item.until}`
        : `${one ? "A payment link is" : `${item.count} payment links are`} locked until ${
            item.until
          }`
  }
}

/** The destination's token service: the wallet's own for the pinned deployment. */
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
