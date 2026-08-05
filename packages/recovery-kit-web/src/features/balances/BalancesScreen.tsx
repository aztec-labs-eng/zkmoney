import { useEffect, useState } from "react"
import { Callout, Card, DataTable, EmptyState, GradientText, Shimmer } from "@obsidion/web-ds"
import { useNavigate, useSearchParams } from "react-router-dom"
import type { NoteBalanceAsset } from "../../domain"
import { NOTE_STATUS_LABELS, formatAmount } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { EnvFilterChips, useEnvFilter } from "../../ui/EnvFilterChips"
import { LifecyclePill } from "../../ui/LifecyclePill"
import { envColumns } from "../../ui/tableColumns"

function statusCell(balance: NoteBalanceAsset): string {
  if (balance.noteStatus === "frozen" && balance.batchesTotal) {
    return `Frozen · ${balance.batchesRefunded ?? 0}/${balance.batchesTotal} refunded`
  }
  return NOTE_STATUS_LABELS[balance.noteStatus]
}

/** "Money in your wallet on the network": spendable notes pre-freeze, refunds post-freeze. */
export function BalancesScreen() {
  const { balances, manifest } = useServices()
  const { expertMode } = usePrefs()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [envFilter, setEnvFilter] = useEnvFilter()
  const [items, setItems] = useState<NoteBalanceAsset[] | null>(null)
  const selectedItem = searchParams.get("item") ?? undefined

  useEffect(() => {
    let alive = true
    void balances.list().then((list) => alive && setItems(list))
    return () => {
      alive = false
    }
  }, [balances])

  const rows = (items ?? []).filter((b) => !envFilter || b.envId === envFilter)

  const action = (balance: NoteBalanceAsset) => {
    if (balance.noteStatus === "spendable") {
      return (
        <button
          type="button"
          className="rk-smallbtn"
          onClick={() => navigate(`/flow/balance/${balance.id}`)}
        >
          Withdraw
        </button>
      )
    }
    if (balance.noteStatus === "frozen") {
      return (
        <button
          type="button"
          className="rk-smallbtn"
          onClick={() => navigate(`/flow/balance/${balance.id}`)}
        >
          Refund
        </button>
      )
    }
    return (
      <span className="zkm-type-caption" style={{ color: "var(--accent-green)" }}>
        Refunded
      </span>
    )
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Balances
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Money in your wallet on the network
          </span>
        </div>
      </div>
      <Callout tone="info" title="This tab works harder than the others">
        Note discovery syncs your encrypted notes with a PXE running in this browser, from the live
        network or a pinned snapshot. The first sync of a frozen environment takes around 5 minutes.
      </Callout>
      <EnvFilterChips value={envFilter} onChange={setEnvFilter} />
      {items === null ? (
        <Shimmer>
          <Card padding={24} style={{ height: 160 }}>
            <span className="zkm-type-body">Syncing notes…</span>
          </Card>
        </Shimmer>
      ) : (
        <DataTable
          columns={[
            {
              key: "amount",
              header: "Amount",
              width: "110px",
              render: (b: NoteBalanceAsset) => (
                <span className="zkm-type-body-semi">{formatAmount(b.amount, b.tokenSymbol)}</span>
              ),
            },
            ...envColumns<NoteBalanceAsset>(manifest, expertMode),
            {
              key: "notes",
              header: "Notes",
              width: "60px",
              align: "right",
              render: (b: NoteBalanceAsset) => String(b.noteCount),
            },
            {
              key: "status",
              header: "Status",
              width: "1fr",
              render: statusCell,
            },
            {
              key: "lifecycle",
              header: "Progress",
              width: "120px",
              render: (b: NoteBalanceAsset) => <LifecyclePill state={b.lifecycle} />,
            },
            {
              key: "action",
              header: "",
              width: "125px",
              align: "right",
              render: action,
            },
          ]}
          rows={rows}
          rowKey={(b) => b.id}
          selectedKey={selectedItem}
          empty={
            <EmptyState
              icon="wallet"
              title="No balances found"
              body="Run a scan from Overview, or check another environment."
            />
          }
        />
      )}
    </div>
  )
}
