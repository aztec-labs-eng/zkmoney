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
import {
  PaylinkService,
  TokenService,
  type MetadataMigrationService,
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
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { formatUnits } from "viem"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { usd } from "../../ui/format"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import type { HistoricResidualSummary } from "./historicResiduals"
import {
  probeAccountResiduals,
  reconcilePendingPaylinks,
  type ResidualDestination,
} from "./probeAccountResiduals"
import { watchForFreeze } from "./freezeWatch"
import { runIntraRollupMigration } from "./runIntraRollupMigration"
import { migrationSummary } from "./migrationArrival"
import { loadMigrationFee, migrationAmounts } from "./migrationFee"
import { useBusyLabel, useLeavingLosesTransaction } from "../operations/operations"
import { runUserFlow, useUserFlowActive } from "../provingGate"
import { OperationHandOff } from "../operations/OperationHandOff"
import "./migration.css"
import { createWebMetadataMigration, webMetadataMigrationKey } from "./createWebMetadataMigration"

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
  const [destinations, setDestinations] = useState<ReadonlyMap<string, ResidualDestination>>(
    new Map(),
  )
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [scanRevision, setScanRevision] = useState(0)
  // The last probe ran to a result: a locked wallet or a manifest with no history reads nothing.
  const [scanned, setScanned] = useState(false)
  const repointed = useProfileRepoint()
  const [repointDismissed, setRepointDismissed] = useState(false)
  // Its Reload would end a running proof, so the prompt waits for the transaction to settle.
  const losesTransaction = useLeavingLosesTransaction()
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const [resumeSource, setResumeSource] = useState<OxideEnvTuple | null>(null)
  const [metadataRecord, setMetadataRecord] = useState<MetadataMigrationRecord | null>(null)
  const [funding, setFunding] = useState<Awaited<ReturnType<MetadataMigrationService["funding"]>>>()
  const migrationRun = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => migrationRun.current?.abort(), [obsidionWallet, obsidionAccount])

  // A source moves into the pinned deployment, or into the product of its asset.
  const destinationOf = useCallback(
    (tuple: OxideEnvTuple) => destinations.get(tuple.portal.toLowerCase())?.tuple ?? current,
    [destinations, current],
  )
  const metadataFlowOf = (tuple: OxideEnvTuple) =>
    !!destinationOf(tuple)?.updateMetadataSIPAImplementation
  const amountOf = (tuple: OxideEnvTuple, balance: bigint) =>
    formatAmount(balance, destinations.get(tuple.portal.toLowerCase()), current)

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
    setDestinations(found.destinations ?? new Map())
    setResiduals(found.residuals)
    setPendingWithdrawals(found.pendingWithdrawals)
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
      setDestinations(found.destinations ?? new Map())
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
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
          webMetadataMigrationKey(destinationOf(source) ?? current, source, obsidionAccount),
        )
        if (cancelled) return
        if (!raw) continue
        const record = JSON.parse(raw) as MetadataMigrationRecord
        if (record.phase === "done") continue
        setResumeSource(source)
        setMetadataRecord(record)
        return
      }
      if (
        historic.length === 0 &&
        current.updateMetadataSIPAImplementation &&
        tokenService &&
        contractService
      ) {
        const session = await createWebMetadataMigration({
          wallet: obsidionWallet,
          account: obsidionAccount,
          contractService,
          toTokenService: tokenService,
          historic: current,
          current,
        })
        if ((await session.service.needsMigration()) && !cancelled) setResumeSource(current)
      }
    })().catch((error) => console.warn("[migration] metadata probe failed:", error))
    return () => {
      cancelled = true
    }
  }, [
    obsidionWallet,
    obsidionAccount,
    current,
    historic,
    destinationOf,
    tokenService,
    contractService,
  ])

  useEffect(() => {
    if (!obsidionWallet) return
    void reconcilePendingPaylinks(obsidionWallet, checkSpent).catch((error) =>
      console.warn("[migration] paylink reconcile failed:", error),
    )
  }, [obsidionWallet, checkSpent, scanRevision])

  // A frozen source moves through the metadata flow, and only what one refund batch can afford.
  const [movable, setMovable] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [movableFailed, setMovableFailed] = useState(false)
  useEffect(() => {
    // A destination with the metadata-update SIPA settles every source through it.
    const frozen = residuals.filter(
      (r) =>
        r.frozen &&
        (r.balance > 0n || r.sweptDeposits > 0) &&
        !!destinationOf(r.tuple)?.updateMetadataSIPAImplementation,
    )
    if (
      !frozen.length ||
      !obsidionWallet ||
      !obsidionAccount ||
      !current ||
      !tokenService ||
      !contractService
    ) {
      setMovable(new Map())
      setMovableFailed(false)
      return
    }
    let cancelled = false
    void (async () => {
      const next = new Map<string, boolean>()
      let failed = false
      for (const r of frozen) {
        try {
          const destination = destinationOf(r.tuple)!
          const session = await createWebMetadataMigration({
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
          })
          next.set(r.tuple.portal.toLowerCase(), await session.service.movable())
        } catch (error) {
          failed = true
          console.warn(`[migration] movable check failed for ${r.tuple.portal}:`, error)
        }
      }
      if (cancelled) return
      setMovable(next)
      setMovableFailed(failed)
    })()
    return () => {
      cancelled = true
    }
  }, [
    residuals,
    destinationOf,
    obsidionWallet,
    obsidionAccount,
    current,
    tokenService,
    contractService,
  ])
  // Without the metadata flow nothing moves a frozen source, and nothing moves a source awaiting
  // its freeze. A live source moves only into the pinned deployment.
  const movableState = (r: HistoricResidualSummary) =>
    r.awaitingFreeze
      ? false
      : !r.frozen
        ? r.balance > 0n && destinationOf(r.tuple) === current
        : metadataFlowOf(r.tuple)
          ? movable.get(r.tuple.portal.toLowerCase())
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
  const migratable = residuals.find((r) => movableState(r) === true)
  // A frozen source still being checked is neither offered nor written off yet.
  const checkingMovable = residuals.some(
    (r) => r.frozen && (r.balance > 0n || r.sweptDeposits > 0) && movableState(r) === undefined,
  )
  const source = resumeSource ?? migratable?.tuple
  const metadataFlow = !!source && metadataFlowOf(source)
  const scanFailed = residuals.some((r) => r.incomplete) || movableFailed
  const amount =
    migratable && migratable.balance > 0n
      ? amountOf(migratable.tuple, migratable.balance)
      : ""
  // Read per deployment pair; a failed read shows no fee and blocks nothing.
  const fee = useQuery({
    queryKey: ["migration-fee", current?.portal],
    queryFn: () => loadMigrationFee(current!),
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

  // Residuals with nothing to do right now (a deposit in transit, a paylink still in its claim
  // window) are a notification, not a boot modal: the modal asks only for an action.
  const notes = residuals.flatMap((r) => {
    const stuck = r.frozen && movableState(r) === false
    return residualNotes(
      r,
      amountOf(r.tuple, r.balance),
      !stuck ? undefined : metadataFlowOf(r.tuple) ? "small" : "frozen",
    )
  })
  const description = notes.join(" · ")
  useEffect(() => {
    if (migratable || checkingMovable || !description) return
    void (async () => {
      const store = AppNotificationStore.get(webStorage)
      await store.load()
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
  }, [migratable, checkingMovable, description])
  // A complete scan with nothing left retires the row.
  const nothingLeft = scanned && !scanFailed && !checkingMovable && notes.length === 0
  useEffect(() => {
    if (!nothingLeft) return
    void AppNotificationStore.get(webStorage).dismiss(RESIDUALS_NOTIFICATION_ID).catch(console.warn)
  }, [nothingLeft])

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
        const destination = destinationOf(source)!
        const session = await createWebMetadataMigration({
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

  if (dismissed || (!migratable && !scanFailed && !source)) return null

  const close = () => {
    migrationRun.current?.abort()
    setDismissed(true)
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

/**
 * What a residual that needs no action right now amounts to, in a few words each. A frozen balance
 * stays when no refund batch can afford it, or when the destination cannot take a frozen source.
 */
function residualNotes(
  r: HistoricResidualSummary,
  amount: string,
  stranded?: "small" | "frozen",
): string[] {
  const notes: string[] = []
  if (r.awaitingFreeze && r.balance > 0n) {
    notes.push(`${amount} on the previous version, ready to move when it freezes`)
  }
  if (stranded && r.balance > 0n) {
    notes.push(stranded === "small" ? `${amount} too small to move` : `${amount} on a frozen version`)
  }
  if (r.sweptDeposits > 0) notes.push(`${r.sweptDeposits} unclaimed deposit(s)`)
  if (r.inTransitDeposits > 0) notes.push(`${r.inTransitDeposits} deposit(s) in transit`)
  if (r.waitingDeposits > 0) {
    notes.push(`${r.waitingDeposits} deposit(s) waiting on the old network`)
  }
  if (r.paylinkEscrows > 0) notes.push(`${r.paylinkEscrows} open paylink(s)`)
  if (r.lockedPaylinks.length > 0) {
    notes.push(
      `${r.lockedPaylinks.length} paylink(s) locked until ${lockedUntilLabel(r.lockedPaylinks)}`,
    )
  }
  return notes
}

/** A balance in dollars when it moves into the pinned deployment, else in its asset's units. */
function formatAmount(
  balance: bigint,
  destination: ResidualDestination | undefined,
  current: OxideEnvTuple | null,
): string {
  const units = formatUnits(balance, DEFAULT_DECIMALS)
  if (!destination || destination.tuple === current || !destination.symbol)
    return usd(Number(units))
  const count = Number(units).toLocaleString(undefined, { maximumFractionDigits: 4 })
  return `${count} ${destination.symbol}`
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
