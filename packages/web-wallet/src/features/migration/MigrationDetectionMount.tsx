/**
 * Boot-time migration detection: fetch the oxide manifest's retired deployments
 * (`versions.<v>.history[]`) and pop the "Migration detected" modal when the signed-in account
 * still holds residual funds on any of them (`probeHistoricResiduals`). Mounted inside WalletGate
 * (post-PXE, post-unlock) because the probes need the wallet + account.
 *
 * Close is a SESSION dismiss only — funds on a retired deployment stay detectable, so the modal
 * returns next boot until they are migrated. Detection failures are swallowed: this must never
 * break the wallet's boot.
 */
import { useEffect, useState } from "react"
import {
  useAccountContext,
  useAztecContext,
  SIPADepositStore,
  TransactionStorage,
} from "@obsidion/front-core"
import { IntraRollupMigrationService } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { shortAddr } from "../../ui/format"
import { probeHistoricResiduals, type HistoricResidualSummary } from "./historicResiduals"

// NOTE: This is intra migration.

export function MigrationDetectionMount() {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [residuals, setResiduals] = useState<HistoricResidualSummary[]>([])
  const [currentPortal, setCurrentPortal] = useState("")
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount) return
    let cancelled = false
    void (async () => {
      const config = getConfig()
      const { current, historic } = await IntraRollupMigrationService.detectHistoricDeployments(
        config.oxideProfile,
      )
      // Steady state: no retired deployments in the manifest — zero probe cost.
      if (historic.length === 0) return

      const depositStore = SIPADepositStore.get(webStorage)
      await depositStore.load()
      const found = await probeHistoricResiduals({
        wallet: obsidionWallet,
        account: obsidionAccount,
        publicClient: l1PublicClient(config),
        current,
        historic,
        records: depositStore.list(),
        rows: await TransactionStorage.get(webStorage).getTransactions(),
      })
      if (cancelled) return
      setCurrentPortal(current.portal)
      setResiduals(found.filter((r) => r.hasResiduals))
    })().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [obsidionWallet, obsidionAccount])

  if (dismissed || residuals.length === 0) return null

  return (
    <div className="ww-modal-overlay" onClick={() => setDismissed(true)}>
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
          <p key={r.tuple.portal} className="ww-text-muted">
            {shortAddr(r.tuple.portal)} → {shortAddr(currentPortal)}
            {r.balance > 0n ? " · balance" : ""}
            {r.sweptDeposits > 0 ? ` · ${r.sweptDeposits} unclaimed deposit(s)` : ""}
            {r.paylinkEscrows > 0 ? ` · ${r.paylinkEscrows} open paylink(s)` : ""}
          </p>
        ))}
        <button type="button" onClick={() => setDismissed(true)}>
          Close
        </button>
      </div>
    </div>
  )
}
