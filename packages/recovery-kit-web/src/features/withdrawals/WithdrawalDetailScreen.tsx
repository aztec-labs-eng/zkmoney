import { useEffect, useState } from "react"
import {
  Callout,
  Card,
  ConfirmationSheetDetailRow,
  EmptyState,
  GlassRowCard,
  PrimaryGradientButton,
  ScreenNavBar,
  Shimmer,
} from "@obsidion/web-ds"
import { useNavigate, useParams } from "react-router-dom"
import type { WithdrawalAsset } from "../../domain"
import { WITHDRAWAL_STATE_LABELS, formatAmount } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { EnvironmentChip } from "../../ui/EnvironmentChip"
import { ExpertRow } from "../../ui/ExpertRow"
import { ItemLifecycleTrail } from "../../ui/ItemLifecycleTrail"
import { assetTitle } from "../../ui/assetDisplay"

/** Per-withdrawal detail: finalize on L1, resume tracking, or the honest void explanation. */
export function WithdrawalDetailScreen() {
  const { id = "" } = useParams()
  const { withdrawals } = useServices()
  const navigate = useNavigate()
  const [withdrawal, setWithdrawal] = useState<WithdrawalAsset | null | undefined>(undefined)

  useEffect(() => {
    let alive = true
    void withdrawals.get(id).then((w) => alive && setWithdrawal(w))
    return () => {
      alive = false
    }
  }, [withdrawals, id])

  if (withdrawal === undefined) {
    return (
      <Shimmer>
        <Card padding={24} style={{ height: 200 }}>
          <span className="zkm-type-body">Loading withdrawal…</span>
        </Card>
      </Shimmer>
    )
  }
  if (withdrawal === null) {
    return <EmptyState title="Withdrawal not found" body="It may have been finalized already." />
  }

  return (
    <div className="rk-flow">
      <ScreenNavBar
        title={assetTitle(withdrawal)}
        subtitle={WITHDRAWAL_STATE_LABELS[withdrawal.state]}
        leadingIcon="back"
        onLeading={() => navigate("/withdrawals")}
        titleAlignment="leading"
      />
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0 16px" }}>
        <EnvironmentChip envId={withdrawal.envId} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {withdrawal.state === "void-post-freeze" ? (
          <>
            <Callout tone="warning" title="This burn can never finalize">
              It happened after the freeze checkpoint, so the L1 portal will never accept it. The
              notes it burned are covered by the frozen-balance refund instead. Nothing is lost.
            </Callout>
            <PrimaryGradientButton
              title="Go to the frozen-balance refund"
              onClick={() => navigate(`/balances?env=${withdrawal.envId}`)}
            />
          </>
        ) : (
          <>
            <ItemLifecycleTrail current={withdrawal.lifecycle} />
            <GlassRowCard rowSpacing={10}>
              <ConfirmationSheetDetailRow
                label="Amount"
                value={formatAmount(withdrawal.amount, withdrawal.tokenSymbol)}
              />
              <ConfirmationSheetDetailRow
                label="Relayer tip"
                value={`${withdrawal.processorTip} ${withdrawal.tokenSymbol}`}
              />
              <ExpertRow label="Burn tx" value={withdrawal.burnTxHash} />
            </GlassRowCard>
            {withdrawal.state === "ready-to-submit" ? (
              <PrimaryGradientButton
                title="Finalize on L1"
                onClick={() => navigate(`/flow/withdrawal/${withdrawal.id}`)}
              />
            ) : (
              <PrimaryGradientButton
                title="Resume tracking"
                onClick={() => navigate(`/flow/withdrawal/${withdrawal.id}`)}
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}
