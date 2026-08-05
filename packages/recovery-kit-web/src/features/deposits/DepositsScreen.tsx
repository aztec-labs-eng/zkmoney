import { useEffect, useState } from "react"
import { Card, DataTable, EmptyState, GradientText, Shimmer } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import type { DepositAsset } from "../../domain"
import { STUCK_STATE_LABELS, formatAmount } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { EnvFilterChips, useEnvFilter } from "../../ui/EnvFilterChips"
import { LifecyclePill } from "../../ui/LifecyclePill"
import { envColumns } from "../../ui/tableColumns"

/** "Money you sent in that never arrived." */
export function DepositsScreen() {
  const { deposits, manifest } = useServices()
  const { expertMode } = usePrefs()
  const navigate = useNavigate()
  const [envFilter, setEnvFilter] = useEnvFilter()
  const [items, setItems] = useState<DepositAsset[] | null>(null)

  useEffect(() => {
    let alive = true
    void deposits.list().then((list) => alive && setItems(list))
    return () => {
      alive = false
    }
  }, [deposits])

  const rows = (items ?? []).filter((d) => !envFilter || d.envId === envFilter)

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Deposits
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Money you sent in that never arrived
          </span>
        </div>
      </div>
      <EnvFilterChips value={envFilter} onChange={setEnvFilter} />
      {items === null ? (
        <Shimmer>
          <Card padding={24} style={{ height: 180 }}>
            <span className="zkm-type-body">Looking for stuck deposits…</span>
          </Card>
        </Shimmer>
      ) : (
        <DataTable
          columns={[
            {
              key: "amount",
              header: "Amount",
              width: "120px",
              render: (d: DepositAsset) => (
                <span className="zkm-type-body-semi">{formatAmount(d.amount, d.tokenSymbol)}</span>
              ),
            },
            ...envColumns<DepositAsset>(manifest, expertMode),
            {
              key: "status",
              header: "Why it's stuck",
              width: "1fr",
              render: (d: DepositAsset) => STUCK_STATE_LABELS[d.stuckState],
            },
            {
              key: "lifecycle",
              header: "Progress",
              width: "130px",
              render: (d: DepositAsset) => <LifecyclePill state={d.lifecycle} />,
            },
          ]}
          rows={rows}
          rowKey={(d) => d.id}
          onRowClick={(d) => navigate(`/deposits/${d.id}`)}
          empty={
            <EmptyState
              icon="tray-deposit"
              title="No stuck deposits"
              body={
                envFilter
                  ? "Nothing on this environment. Try another filter."
                  : "Every deposit we can see made it through."
              }
            />
          }
        />
      )}
    </div>
  )
}
