import { useEffect, useState } from "react"
import { Card, DataTable, EmptyState, GradientText, Shimmer } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import type { WithdrawalAsset } from "../../domain"
import { WITHDRAWAL_STATE_LABELS, formatAmount } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { EnvFilterChips, useEnvFilter } from "../../ui/EnvFilterChips"
import { LifecyclePill } from "../../ui/LifecyclePill"
import { envColumns } from "../../ui/tableColumns"

/** "Money you sent out that never completed." */
export function WithdrawalsScreen() {
  const { withdrawals, manifest } = useServices()
  const { expertMode } = usePrefs()
  const navigate = useNavigate()
  const [envFilter, setEnvFilter] = useEnvFilter()
  const [items, setItems] = useState<WithdrawalAsset[] | null>(null)

  useEffect(() => {
    let alive = true
    void withdrawals.list().then((list) => alive && setItems(list))
    return () => {
      alive = false
    }
  }, [withdrawals])

  const rows = (items ?? []).filter((w) => !envFilter || w.envId === envFilter)

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Withdrawals
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Money you sent out that never completed
          </span>
        </div>
      </div>
      <EnvFilterChips value={envFilter} onChange={setEnvFilter} />
      {items === null ? (
        <Shimmer>
          <Card padding={24} style={{ height: 160 }}>
            <span className="zkm-type-body">Looking for unfinished withdrawals…</span>
          </Card>
        </Shimmer>
      ) : (
        <DataTable
          columns={[
            {
              key: "amount",
              header: "Amount",
              width: "120px",
              render: (w: WithdrawalAsset) => (
                <span className="zkm-type-body-semi">{formatAmount(w.amount, w.tokenSymbol)}</span>
              ),
            },
            ...envColumns<WithdrawalAsset>(manifest, expertMode),
            {
              key: "status",
              header: "Status",
              width: "1fr",
              render: (w: WithdrawalAsset) => WITHDRAWAL_STATE_LABELS[w.state],
            },
            {
              key: "tip",
              header: "Relayer tip",
              width: "100px",
              align: "right",
              render: (w: WithdrawalAsset) =>
                w.state === "ready-to-submit" ? `${w.processorTip} ${w.tokenSymbol}` : "-",
            },
            {
              key: "lifecycle",
              header: "Progress",
              width: "130px",
              render: (w: WithdrawalAsset) => <LifecyclePill state={w.lifecycle} />,
            },
          ]}
          rows={rows}
          rowKey={(w) => w.id}
          onRowClick={(w) => navigate(`/withdrawals/${w.id}`)}
          empty={
            <EmptyState
              icon="tray-withdraw"
              title="No unfinished withdrawals"
              body="Every burn we can see was finalized on L1."
            />
          }
        />
      )}
    </div>
  )
}
