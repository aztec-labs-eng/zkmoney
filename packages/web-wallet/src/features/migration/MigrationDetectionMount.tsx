/**
 * Boot-time migration detection: pop the "Migration detected" modal when the signed-in account
 * still holds residual funds on a retired oxide deployment (`probeAccountResiduals`). Mounted
 * inside WalletGate (post-PXE, post-unlock) because the probes need the wallet + account.
 *
 * Close is a SESSION dismiss only — funds on a retired deployment stay detectable, so the modal
 * returns next boot until they are migrated. Detection failures are swallowed: this must never
 * break the wallet's boot. Migrate runs `IntraRollupMigrationService` for a private-balance residual.
 */
import { useCallback, useEffect, useState } from "react"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { IntraRollupMigrationError } from "@obsidion/sdk"
import { showReportableError } from "../../errors/errorModal"
import { shortAddr } from "../../ui/format"
import type { HistoricResidualSummary } from "./historicResiduals"
import { probeAccountResiduals } from "./probeAccountResiduals"
import { runIntraRollupMigration } from "./runIntraRollupMigration"

/** "refundable on <date>" for an escrow that must wait out its claim window. */
const expiryLabel = (untilSec: number) => new Date(untilSec * 1000).toLocaleDateString()

export function MigrationDetectionMount() {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner, loadAssets } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const [residuals, setResiduals] = useState<HistoricResidualSummary[]>([])
  const [current, setCurrent] = useState<OxideEnvTuple | null>(null)
  const [pendingWithdrawals, setPendingWithdrawals] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [phase, setPhase] = useState("")

  const refresh = useCallback(async () => {
    if (!obsidionWallet || !obsidionAccount) return
    const found = await probeAccountResiduals(obsidionWallet, obsidionAccount)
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
      if (cancelled || !found) return
      setCurrent(found.current)
      setResiduals(found.residuals)
      setPendingWithdrawals(found.pendingWithdrawals)
    })().catch((error) => console.warn("[migration] boot probe failed:", error))
    return () => {
      cancelled = true
    }
  }, [obsidionWallet, obsidionAccount])

  const migratable = residuals.find((r) => r.balance > 0n)

  const onMigrate = async () => {
    if (
      !migratable ||
      !current ||
      !obsidionWallet ||
      !obsidionAccount ||
      !tokenService ||
      !contractService
    ) {
      return
    }
    setMigrating(true)
    setPhase("migrating")
    try {
      await runIntraRollupMigration({
        wallet: obsidionWallet,
        account: obsidionAccount,
        contractService,
        toTokenService: tokenService,
        historic: migratable.tuple,
        current,
        teeSigner,
      })
      await loadAssets({ bypassLoadingCheck: true })
      await refresh()
      setPhase("")
    } catch (error) {
      const phaseLabel = error instanceof IntraRollupMigrationError ? error.phase : undefined
      setPhase(phaseLabel ? `failed at ${phaseLabel}` : "failed")
      showReportableError(error, "migration:intra-rollup")
    } finally {
      setMigrating(false)
    }
  }

  if (dismissed || residuals.length === 0) return null

  return (
    <div
      className="ww-modal-overlay"
      onClick={() => {
        if (!migrating) setDismissed(true)
      }}
    >
      <div
        className="ww-modal"
        data-testid="migration-detected-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2>Migration detected</h2>
        <p>
          Your funds live on a retired deployment. Migrate them to keep everything in one place.
        </p>
        {residuals.map((r) => (
          <div key={r.tuple.portal}>
            <p className="ww-text-muted">
              {shortAddr(r.tuple.portal)} → {shortAddr(current?.portal ?? "")}
              {r.balance > 0n ? " · balance" : ""}
              {r.sweptDeposits > 0 ? ` · ${r.sweptDeposits} unclaimed deposit(s)` : ""}
              {r.paylinkEscrows > 0 ? ` · ${r.paylinkEscrows} open paylink(s)` : ""}
            </p>
            {r.inTransitDeposits > 0 ? (
              <p className="ww-text-muted" data-testid="migration-in-transit-deposits">
                {r.inTransitDeposits} deposit(s) never entered this deployment — use Recover on the
                Activity row to send the funds back to an Ethereum address.
              </p>
            ) : null}
            {r.escrowActionable > 0 ? (
              <p className="ww-text-muted" data-testid="migration-escrow-actionable">
                {r.escrowActionable} link(s) can be reclaimed now — open the link&apos;s row in
                Activity and use Cancel link / Reclaim funds.
              </p>
            ) : null}
            {r.escrowWaitUntilSec != null ? (
              <p className="ww-text-muted" data-testid="migration-escrow-wait">
                Open paylink(s) can be refunded once their claim window closes on{" "}
                {expiryLabel(r.escrowWaitUntilSec)} — nothing to do yet. This reminder returns until
                they are reclaimed.
              </p>
            ) : null}
          </div>
        ))}
        {pendingWithdrawals > 0 ? (
          <p className="ww-text-muted" data-testid="migration-pending-withdrawals">
            {pendingWithdrawals} withdrawal(s) in progress — unaffected by migration.
          </p>
        ) : null}
        {phase ? <p className="ww-text-muted">{phase}</p> : null}
        <button type="button" onClick={() => setDismissed(true)} disabled={migrating}>
          Close
        </button>
        {migratable ? (
          <button type="button" onClick={() => void onMigrate()} disabled={migrating}>
            {migrating ? "Migrating…" : "Migrate"}
          </button>
        ) : null}
      </div>
    </div>
  )
}
