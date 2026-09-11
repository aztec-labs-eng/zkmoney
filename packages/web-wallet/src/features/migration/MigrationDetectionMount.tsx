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
 * Close is a SESSION dismiss only — funds on a retired deployment stay detectable, so the modal
 * returns next boot until they are migrated. Detection failures are swallowed: this must never
 * break the wallet's boot. Migrate runs `IntraRollupMigrationService` for a private-balance residual.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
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
  IntraRollupMigrationError,
  PaylinkService,
  type MetadataMigrationService,
} from "@obsidion/sdk"
import { formatUnits } from "viem"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { shortAddr } from "../../ui/format"
import type { HistoricResidualSummary } from "./historicResiduals"
import { probeAccountResiduals, reconcilePendingPaylinks } from "./probeAccountResiduals"
import { runIntraRollupMigration } from "./runIntraRollupMigration"
import { createWebMetadataMigration, webMetadataMigrationKey } from "./createWebMetadataMigration"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { runUserFlow } from "../provingGate"

export const PROFILE_REPOINT_POLL_MS = 5 * 60_000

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
  const [phase, setPhase] = useState("")
  const [scanRevision, setScanRevision] = useState(0)
  const repointed = useProfileRepoint()
  const [repointDismissed, setRepointDismissed] = useState(false)
  const [resumeSource, setResumeSource] = useState<OxideEnvTuple | null>(null)
  const [metadataRecord, setMetadataRecord] = useState<MetadataMigrationRecord | null>(null)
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
    if (!found) {
      setResiduals([])
      return
    }
    setCurrent(found.current)
    setResiduals(found.residuals)
    setPendingWithdrawals(found.pendingWithdrawals)
  }, [obsidionWallet, obsidionAccount])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    void (async () => {
      const found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
      if (cancelled) return
      setScanRevision((n) => n + 1)
      if (!found) return
      setCurrent(found.current)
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
  }, [obsidionWallet, obsidionAccount, current, historic, tokenService, contractService])

  useEffect(() => {
    if (!obsidionWallet) return
    void reconcilePendingPaylinks(obsidionWallet, checkSpent).catch((error) =>
      console.warn("[migration] paylink reconcile failed:", error),
    )
  }, [obsidionWallet, checkSpent, scanRevision])

  const migratable = residuals.find((r) => r.balance > 0n)
  const source = resumeSource ?? migratable?.tuple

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
    setPhase("migrating")
    try {
      if (current.updateMetadataSIPAImplementation) {
        const session = await createWebMetadataMigration({
          wallet: obsidionWallet,
          account: obsidionAccount,
          contractService,
          toTokenService: tokenService,
          historic: source,
          current,
        })
        const unsubscribe = session.controller.subscribe(() => {
          if (run.signal.aborted) return
          const record = session.controller.getSnapshot()
          setMetadataRecord(record)
          if (record) setPhase(metadataMigrationPhaseLabel[record.phase])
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
            await loadAssets({ bypassLoadingCheck: true })
            await refresh()
          }
        } finally {
          unsubscribe()
        }
        return
      }
      await runIntraRollupMigration({
        wallet: obsidionWallet,
        account: obsidionAccount,
        contractService,
        toTokenService: tokenService,
        historic: source,
        current,
      })
      await loadAssets({ bypassLoadingCheck: true })
      await refresh()
      setPhase("")
    } catch (error) {
      const phaseLabel = error instanceof IntraRollupMigrationError ? error.phase : undefined
      setPhase(phaseLabel ? `failed at ${phaseLabel}` : "failed")
      showReportableError(error, "migration:intra-rollup")
    } finally {
      if (migrationRun.current === run) migrationRun.current = undefined
      setMigrating(false)
    }
  }

  if (repointed && !repointDismissed) {
    return (
      <div className="ww-modal-overlay" onClick={() => setRepointDismissed(true)}>
        <div
          className="ww-modal"
          data-testid="migration-repoint-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <h2>New deployment</h2>
          <p>A new deployment is live. Reload to migrate your funds.</p>
          <button type="button" onClick={() => setRepointDismissed(true)}>
            Later
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }

  if (dismissed || (residuals.length === 0 && !resumeSource)) return null

  return (
    <Modal
      variant="bare"
      label="Migration detected"
      onClose={migrating ? undefined : () => setDismissed(true)}
    >
      <div data-testid="migration-detected-modal">
        <h2>Migration detected</h2>
        <p>
          {residuals.length > 0
            ? "Your funds live on a retired deployment. Migrate them to keep everything in one place."
            : "Update your wallet registration for this deployment. With no old funds, you will need to fund the migration address."}
        </p>
        {residuals.map((r) => (
          <p key={r.tuple.portal} className="ww-text-muted">
            {shortAddr(r.tuple.portal)} → {shortAddr(current?.portal ?? "")}
            {r.balance > 0n ? " · balance" : ""}
            {r.sweptDeposits > 0 ? ` · ${r.sweptDeposits} unclaimed deposit(s)` : ""}
            {r.inTransitDeposits > 0 ? ` · ${r.inTransitDeposits} deposit(s) in transit` : ""}
            {r.incomplete ? " · deposit check failed" : ""}
            {r.paylinkEscrows > 0 ? ` · ${r.paylinkEscrows} open paylink(s)` : ""}
            {r.lockedPaylinks.length > 0
              ? ` · ${r.lockedPaylinks.length} paylink(s) locked until ${lockedUntilLabel(
                  r.lockedPaylinks,
                )} — we'll notify you when they can be reclaimed`
              : ""}
          </p>
        ))}
        {pendingWithdrawals > 0 ? (
          <p className="ww-text-muted" data-testid="migration-pending-withdrawals">
            {pendingWithdrawals} withdrawal(s) in progress — unaffected by migration.
          </p>
        ) : null}
        {phase ? <p className="ww-text-muted">{phase}</p> : null}
        {metadataRecord?.error ? <p role="alert">{metadataRecord.error}</p> : null}
        {funding && metadataRecord?.phase !== "done" ? (
          <p>
            {funding.external ? "Fund" : "Your source funds will arrive at"} your prepared migration
            address <code>{funding.address}</code>.
            {funding.external ? (
              <>
                {" "}
                Send at least {formatUnits(funding.minimumAmount, funding.decimals)}{" "}
                {funding.symbol} (token <code>{funding.token}</code>) on L1 to cover the fee and a
                positive deposit.
              </>
            ) : null}{" "}
            The settlement fee is {formatUnits(funding.fee, funding.decimals)} {funding.symbol}; the
            remainder is deposited into your wallet. The metadata update and deposit are visible
            together on L1.
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => {
            migrationRun.current?.abort()
            setDismissed(true)
          }}
        >
          {migrating ? "Pause after current step" : "Close"}
        </button>
        {residuals.some((r) => r.incomplete) ? (
          <button type="button" onClick={() => void refresh()} disabled={migrating || refreshing}>
            Retry
          </button>
        ) : null}
        {source ? (
          <button type="button" onClick={() => void onMigrate()} disabled={migrating}>
            {migrating ? "Migrating…" : metadataRecord ? "Continue migration" : "Migrate"}
          </button>
        ) : null}
      </div>
    </Modal>
  )
}
