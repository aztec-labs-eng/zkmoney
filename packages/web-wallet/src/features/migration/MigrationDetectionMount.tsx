import { reloadPage } from "../../platform/storage/walletStorage"
import { Modal } from "../../ui/Modal"
/**
 * Boot-time migration detection: pop the "Migration detected" modal when the signed-in account
 * still holds residual funds on a retired oxide deployment (`probeAccountResiduals`). Mounted
 * inside WalletGate (post-PXE, post-unlock) because the probes need the wallet + account.
 *
 * Paylinks still inside their claim window cannot be refunded yet; `probeAccountResiduals` hands
 * them to `PendingPaylinkMigrationService`, which waits out the window and mints a reclaim
 * notification once chain time passes it.
 *
 * "Later" is a SESSION dismiss only — funds on a retired deployment stay detectable, so the modal
 * returns next boot until they are moved. Detection failures are swallowed: this must never break
 * the wallet's boot. "Move funds" runs the exit half of the migration (`runIntraRollupMigration`)
 * under `OperationHandOff`: the modal shows the working beat, labeled "Publishing your new address"
 * while the arrival publishes, until the passkey signs the burn; then it closes into the bell and
 * the exit and the arrival ride the withdrawal and deposit rails. Residuals with nothing to do
 * right now become a notification instead of a modal.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AppNotificationStore,
  bootPriority,
  checkSpentViaPaylinkService,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  metadataMigrationPhaseLabel,
  runMetadataMigration,
  type MetadataMigrationRecord,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { PaylinkService, type MetadataMigrationService } from "@obsidion/sdk"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { formatUnits } from "viem"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { usd } from "../../ui/format"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import type { HistoricResidualSummary } from "./historicResiduals"
import { probeAccountResiduals, reconcilePendingPaylinks } from "./probeAccountResiduals"
import { runIntraRollupMigration } from "./runIntraRollupMigration"
import { migrationSummary } from "./migrationArrival"
import { loadMigrationFee, migrationAmounts } from "./migrationFee"
import { useBusyLabel, useLeavingLosesTransaction } from "../operations/operations"
import { runUserFlow, useUserFlowActive } from "../provingGate"
import { OperationHandOff } from "../operations/OperationHandOff"
import "./migration.css"
import { createWebMetadataMigration, webMetadataMigrationKey } from "./createWebMetadataMigration"
import { setRegistrationMigrationNeeded, useMigrationDialogRequest } from "./migrationDialog"

export const PROFILE_REPOINT_POLL_MS = 5 * 60_000

const RESIDUALS_NOTIFICATION_ID = "migration:residuals"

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
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [scanRevision, setScanRevision] = useState(0)
  // The last probe ran to a result: a locked wallet or a manifest with no history reads nothing.
  const [scanned, setScanned] = useState(false)
  const [chainTimeUnknown, setChainTimeUnknown] = useState(false)
  // Opened on request: with nothing to move or register, the dialog lists what is left.
  const [requested, setRequested] = useState(false)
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
  // Nothing on a retired version can move, and the account still has to update its registration.
  const [registrationOnly, setRegistrationOnly] = useState(false)
  const [funding, setFunding] = useState<Awaited<ReturnType<MetadataMigrationService["funding"]>>>()
  const migrationRun = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => migrationRun.current?.abort(), [obsidionWallet, obsidionAccount])

  const checkSpent = useMemo(
    () =>
      obsidionWallet && obsidionAccount && tokenService && contractService
        ? checkSpentViaPaylinkService(
            new PaylinkService(obsidionWallet, obsidionAccount, tokenService, contractService),
          )
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, contractService],
  )

  const refresh = useCallback(async () => {
    if (!obsidionWallet || !obsidionAccount) return
    setRefreshing(true)
    let found: Awaited<ReturnType<typeof probeAccountResiduals>>
    try {
      found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
    } catch (error) {
      console.warn("[migration] re-probe failed:", error)
      return
    } finally {
      setRefreshing(false)
    }
    setScanRevision((n) => n + 1)
    setScanned(!!found)
    if (!found) {
      setResiduals([])
      return
    }
    setCurrent(found.current)
    setResiduals(found.residuals)
    setPendingWithdrawals(found.pendingWithdrawals)
    setChainTimeUnknown(!!found.chainTimeUnknown)
  }, [obsidionWallet, obsidionAccount])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    void (async () => {
      await bootPriority.whenBalanceSettled()
      if (cancelled) return
      const found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
      if (cancelled) return
      setScanRevision((n) => n + 1)
      setScanned(!!found)
      if (!found) return
      setCurrent(found.current)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
      setChainTimeUnknown(!!found.chainTimeUnknown)
      setHistoric(found.historic ?? [])
    })().catch((error) => console.warn("[migration] boot probe failed:", error))
    return () => {
      cancelled = true
    }
  }, [obsidionWallet, obsidionAccount])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !current || !historic) return
    let cancelled = false
    void (async () => {
      for (const source of [...historic, current]) {
        const raw = await webStorage.getItem(
          webMetadataMigrationKey(current, source, obsidionAccount),
        )
        if (cancelled) return
        if (!raw) continue
        const record = JSON.parse(raw) as MetadataMigrationRecord
        if (record.phase === "done") continue
        setResumeSource(source)
        setMetadataRecord(record)
        return
      }
      setRecordChecked(true)
    })().catch((error) => console.warn("[migration] metadata probe failed:", error))
    return () => {
      cancelled = true
    }
  }, [obsidionWallet, obsidionAccount, current, historic])

  useEffect(() => {
    if (!obsidionWallet) return
    void reconcilePendingPaylinks(obsidionWallet, checkSpent).catch((error) =>
      console.warn("[migration] paylink reconcile failed:", error),
    )
  }, [obsidionWallet, checkSpent, scanRevision])

  // A destination with the metadata-update SIPA settles every source through it.
  const metadataFlow = !!current?.updateMetadataSIPAImplementation
  // Through the metadata flow a source moves only what its first batch can afford. A result
  // belongs to the scan it was checked for; a newer scan's sources are unchecked until it lands.
  const [checked, setChecked] = useState<{
    residuals: HistoricResidualSummary[]
    movable: ReadonlyMap<string, boolean>
    failed: boolean
  }>()
  useEffect(() => {
    const sources = residuals.filter(holdsFunds)
    if (
      !sources.length ||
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
    void (async () => {
      const next = new Map<string, boolean>()
      let failed = false
      for (const r of sources) {
        try {
          const session = await createWebMetadataMigration({
            wallet: obsidionWallet,
            account: obsidionAccount,
            contractService,
            toTokenService: tokenService,
            historic: r.tuple,
            current,
          })
          next.set(r.tuple.portal.toLowerCase(), await session.service.movable())
        } catch (error) {
          failed = true
          console.warn(`[migration] movable check failed for ${r.tuple.portal}:`, error)
        }
      }
      if (cancelled) return
      setChecked({ residuals, movable: next, failed })
    })()
    return () => {
      cancelled = true
    }
  }, [residuals, metadataFlow, obsidionWallet, obsidionAccount, current, tokenService, contractService])
  // Without the metadata flow a live balance moves whole, and nothing moves a frozen source.
  const movable = checked?.residuals === residuals ? checked : undefined
  const movableState = (r: HistoricResidualSummary) =>
    !metadataFlow
      ? !r.frozen && r.balance > 0n
      : holdsFunds(r)
        ? movable?.movable.get(r.tuple.portal.toLowerCase())
        : false
  const migratable = residuals.find((r) => movableState(r) === true)
  // A source still being checked is neither offered nor written off yet.
  const checkingMovable = residuals.some((r) => movableState(r) === undefined)
  const scanFailed = residuals.some((r) => r.incomplete) || !!movable?.failed
  // Only a complete inventory with nothing to move or resume falls through to the registration
  // update, so an unreadable source never reads as an empty one.
  const nothingToMove =
    scanned && recordChecked && !scanFailed && !checkingMovable && !migratable && !resumeSource
  useEffect(() => {
    if (
      !nothingToMove ||
      !metadataFlow ||
      !obsidionWallet ||
      !obsidionAccount ||
      !current ||
      !tokenService ||
      !contractService
    ) {
      setRegistrationOnly(false)
      return
    }
    let cancelled = false
    void (async () => {
      const session = await createWebMetadataMigration({
        wallet: obsidionWallet,
        account: obsidionAccount,
        contractService,
        toTokenService: tokenService,
        historic: current,
        current,
      })
      const needed = await session.service.needsMigration()
      if (!cancelled) setRegistrationOnly(needed)
    })().catch((error) => console.warn("[migration] registration check failed:", error))
    return () => {
      cancelled = true
    }
  }, [
    nothingToMove,
    metadataFlow,
    obsidionWallet,
    obsidionAccount,
    current,
    tokenService,
    contractService,
  ])
  const source = resumeSource ?? migratable?.tuple ?? (registrationOnly ? current : undefined)
  // The metadata flow is what registers the account on this version.
  const registrationUpdate = metadataFlow && !!source
  useEffect(() => setRegistrationMigrationNeeded(registrationUpdate), [registrationUpdate])
  useEffect(() => () => setRegistrationMigrationNeeded(false), [])
  const request = useMigrationDialogRequest()
  const seenRequest = useRef(request)
  useEffect(() => {
    if (request === seenRequest.current) return
    seenRequest.current = request
    setDismissed(false)
    setRequested(true)
  }, [request])
  const amount =
    migratable && migratable.balance > 0n
      ? usd(Number(formatUnits(migratable.balance, DEFAULT_DECIMALS)))
      : ""
  // Read per deployment pair; a failed read shows no fee and blocks nothing.
  const fee = useQuery({
    queryKey: ["migration-fee", migratable?.tuple.portal, current?.portal],
    queryFn: () => loadMigrationFee(migratable!.tuple, current!),
    enabled: !!migratable && !!current && !metadataFlow,
    staleTime: Infinity,
    retry: false,
  })
  const quote =
    migratable && fee.data
      ? migrationAmounts({
          amount: formatUnits(migratable.balance, DEFAULT_DECIMALS),
          rawAmount: migratable.balance.toString(),
          ...fee.data,
        })
      : undefined
  const feeValue = (display: string | undefined) =>
    fee.isPending ? "…" : display ? `~${usd(Number(display))}` : undefined

  const stranded = (r: HistoricResidualSummary) =>
    (r.frozen || metadataFlow) && movableState(r) === false
      ? metadataFlow
        ? ("small" as const)
        : ("frozen" as const)
      : undefined
  const notes = residuals.flatMap((r) => residualItems(r, stranded(r)).map(itemNote))
  // What can't move now. Residuals with nothing to do (a deposit in transit, a paylink still in its
  // claim window) are a notification, not a boot modal: the modal asks only for an action.
  const stuck = residuals.flatMap((r) => residualItems(r, stranded(r), movableState(r) === true))
  const description = stuck.map(itemNote).join(" · ")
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

  // Past the hand-off the migration outlives the modal: its withdrawal record's rows report it.
  const left = useRef(false)
  const onLeave = useCallback(() => {
    left.current = true
    setDismissed(true)
  }, [])

  const onMigrate = async () => {
    if (migrationRun.current) return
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
    setMigrating(true)
    left.current = false
    try {
      if (metadataFlow) {
        const session = await createWebMetadataMigration({
          wallet: obsidionWallet,
          account: obsidionAccount,
          contractService,
          toTokenService: tokenService,
          historic: source,
          current,
        })
        const unsubscribe = session.controller.subscribe(() => {
          if (!run.signal.aborted) setMetadataRecord(session.controller.getSnapshot())
        })
        try {
          await session.controller.load()
          setResumeSource(source)
          let shownPlan: string | undefined
          const record = await runUserFlow(() =>
            runMetadataMigration(session.controller, {
              signal: run.signal,
              onProgress: async () => {
                const plan = session.controller.getSnapshot()?.plan
                if (plan && plan !== shownPlan) {
                  const funding = await session.service.funding(plan)
                  if (!run.signal.aborted) setFunding(funding)
                  shownPlan = plan
                }
              },
            }),
          )
          if (run.signal.aborted) return
          if (record?.phase === "done") {
            setResumeSource(null)
            await loadAssets()
            await refresh()
          }
        } finally {
          unsubscribe()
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
      setDismissed(true)
      await loadAssets()
      await refresh()
    } catch (error) {
      // Back to the prompt: a closed passkey prompt is the user's own no, anything else is shown.
      if (!left.current && !isPasskeyCancelled(error)) {
        showReportableError(error, "migration:intra-rollup")
      }
    } finally {
      if (migrationRun.current === run) migrationRun.current = undefined
      setMigrating(false)
    }
  }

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
          <p className="ww-logout__body">Reload to move your funds to it.</p>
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

  // Boot never opens the list of what is left; a request does.
  const listing = requested && !migratable && !scanFailed && !source
  if (dismissed || (!migratable && !scanFailed && !source && !listing)) return null

  const close = () => {
    migrationRun.current?.abort()
    setDismissed(true)
    setRequested(false)
  }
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
            !stuck.length && <p className="ww-migration__lead">Nothing is left on an old version.</p>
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
  const phase = metadataRecord ? metadataMigrationPhaseLabel[metadataRecord.phase] : undefined
  return (
    <Modal
      variant="bare"
      label="Move your funds"
      className="ww-modal--create"
      onClose={migrating && !metadataFlow ? undefined : close}
    >
      <div data-testid="migration-detected-modal" className="ww-migration">
        {migrating && !metadataFlow ? (
          <OperationHandOff onLeave={onLeave} />
        ) : (
          <>
            <div className="ww-modal__close">
              <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
            </div>
            <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
              {migratable
                ? "Move your funds"
                : source
                  ? "Update your wallet registration"
                  : "Couldn't check your old funds"}
            </GradientText>
            <p className="ww-migration__lead">
              {migratable
                ? (amount
                    ? `${amount} sits on a retired version of the network. Move it now. `
                    : "Your funds sit on a retired version of the network. Move them now. ") +
                  "One tap, your keys stay the same."
                : source
                  ? "Update your wallet registration for this version. With no old funds, you " +
                    "will need to fund the migration address."
                  : "Some funds on a retired version could not be checked. Try again to see them."}
            </p>
            {migratable && (
              <div className="ww-pay__summary">
                {amount && <ConfirmationSheetDetailRow label="Amount" value={amount} />}
                {!metadataFlow && !fee.isError && (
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
            {phase && <p className="ww-migration__note">{phase}</p>}
            {metadataRecord?.error && (
              <p className="ww-migration__note" role="alert">
                {metadataRecord.error}
              </p>
            )}
            {funding && metadataRecord?.phase !== "done" && (
              <p className="ww-migration__note">
                {funding.external ? "Fund" : "Your source funds will arrive at"} your prepared
                migration address <code>{funding.address}</code>.
                {funding.external && (
                  <>
                    {" "}
                    Send at least {formatUnits(funding.minimumAmount, funding.decimals)}{" "}
                    {funding.symbol} (token <code>{funding.token}</code>) on L1 to cover the fee and
                    a positive deposit.
                  </>
                )}{" "}
                The settlement fee is {formatUnits(funding.fee, funding.decimals)} {funding.symbol};
                the remainder is deposited into your wallet. The metadata update and deposit are
                visible together on L1.
              </p>
            )}
            {migratable && notes.length > 0 && (
              <p className="ww-migration__note">Also there: {notes.join(" · ")}.</p>
            )}
            {pendingWithdrawals > 0 && (
              <p className="ww-migration__note" data-testid="migration-pending-withdrawals">
                {pendingWithdrawals} withdrawal(s) in progress are unaffected.
              </p>
            )}
            {source ? (
              <PrimaryGradientButton
                title={
                  migrating
                    ? "Migrating…"
                    : busy
                      ? busyLabel
                      : metadataRecord
                        ? "Continue migration"
                        : migratable
                          ? "Move funds"
                          : "Migrate"
                }
                isDisabled={busy || migrating}
                onClick={() => void onMigrate()}
              />
            ) : (
              <PrimaryGradientButton
                title="Try again"
                isDisabled={refreshing}
                onClick={() => void refresh()}
              />
            )}
            <button type="button" className="zkm-btn-reset ww-migration__later" onClick={close}>
              {migrating ? "Pause after current step" : "Later"}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}

/** Funds a source's first batch could move: a balance, or a frozen source's unclaimed deposits. */
function holdsFunds(r: HistoricResidualSummary): boolean {
  return r.balance > 0n || (r.frozen && r.sweptDeposits > 0)
}

/** One kind of fund left on a retired version. */
type ResidualItem =
  | { kind: "balance"; amount: bigint; stranded: "small" | "frozen" }
  | { kind: "unclaimed" | "transit" | "waiting" | "link"; count: number }
  | { kind: "locked"; count: number; until: string }

/**
 * What a residual holds, kind by kind. A balance is listed only when `stranded`: no first batch can
 * afford it, or the destination cannot take a frozen source. A source that is `moving` leaves out
 * what Move funds takes: its balance and, when frozen, its unclaimed deposits.
 */
function residualItems(
  r: HistoricResidualSummary,
  stranded?: "small" | "frozen",
  moving = false,
): ResidualItem[] {
  const items: ResidualItem[] = []
  if (stranded && r.balance > 0n) items.push({ kind: "balance", amount: r.balance, stranded })
  if (r.sweptDeposits > 0 && !(moving && r.frozen))
    items.push({ kind: "unclaimed", count: r.sweptDeposits })
  if (r.inTransitDeposits > 0) items.push({ kind: "transit", count: r.inTransitDeposits })
  if (r.waitingDeposits > 0) items.push({ kind: "waiting", count: r.waitingDeposits })
  // With the chain clock unread, a still-escrowed link is neither refundable nor locked yet.
  const links = r.paylinkCandidates.length - r.lockedPaylinks.length
  if (links > 0) items.push({ kind: "link", count: links })
  if (r.lockedPaylinks.length > 0) {
    const until = lockedUntilLabel(r.lockedPaylinks)
    items.push({ kind: "locked", count: r.lockedPaylinks.length, until })
  }
  return items
}

const usdOf = (amount: bigint) => usd(Number(formatUnits(amount, DEFAULT_DECIMALS)))

/** A few words each, for the bell and "Also there". */
function itemNote(item: ResidualItem): string {
  switch (item.kind) {
    case "balance":
      return item.stranded === "small"
        ? `${usdOf(item.amount)} too small to move`
        : `${usdOf(item.amount)} on a frozen version`
    case "unclaimed":
      return `${item.count} unclaimed deposit(s)`
    case "transit":
      return `${item.count} deposit(s) in transit`
    case "waiting":
      return `${item.count} deposit(s) waiting on the old network`
    case "link":
      return `${item.count} open paylink(s)`
    case "locked":
      return `${item.count} paylink(s) locked until ${item.until}`
  }
}

const deposits = (n: number) => (n === 1 ? "A deposit" : `${n} deposits`)
const links = (n: number) => (n === 1 ? "a payment link" : `${n} payment links`)

/** Why each kind is still there, for the dialog's list. */
function itemLine(item: ResidualItem): string {
  const one = "count" in item && item.count === 1
  switch (item.kind) {
    case "balance":
      return `${usdOf(item.amount)} can't be moved now`
    case "unclaimed":
      return `${
        one ? "An unclaimed deposit" : `${item.count} unclaimed deposits`
      } can't be moved now`
    case "transit":
      return `${deposits(item.count)} in transit: the old network hasn't credited ${
        one ? "it" : "them"
      } yet`
    case "waiting":
      return `${deposits(item.count)} waiting: the old network must close its Inbox tree before ${
        one ? "it" : "they"
      } can move`
    case "link":
      return `Funds are still in ${links(item.count)} on the old version`
    case "locked":
      return `${one ? "A payment link is" : `${item.count} payment links are`} locked until ${
        item.until
      }`
  }
}
