import { useEffect, useState } from "react"
import {
  Callout,
  Card,
  DataTable,
  EmptyState,
  GradientText,
  Shimmer,
  TextField,
} from "@obsidion/web-ds"
import { useNavigate, useSearchParams } from "react-router-dom"
import type { PaylinkAsset } from "../../domain"
import { PAYLINK_STATUS_LABELS, formatAmount, formatDate } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { EnvFilterChips, useEnvFilter } from "../../ui/EnvFilterChips"
import { LifecyclePill } from "../../ui/LifecyclePill"
import { envColumns } from "../../ui/tableColumns"

/** "A payment link that's stuck": paste-to-triage first, then everything the scan knows about. */
export function PaylinksScreen() {
  const { paylinks, manifest } = useServices()
  const { expertMode } = usePrefs()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [envFilter, setEnvFilter] = useEnvFilter()
  const [items, setItems] = useState<PaylinkAsset[] | null>(null)
  const [fragment, setFragment] = useState(searchParams.get("link") ?? "")
  const [checking, setChecking] = useState(false)
  const [triaged, setTriaged] = useState<PaylinkAsset | null>(null)
  const selectedItem = searchParams.get("item") ?? undefined

  useEffect(() => {
    let alive = true
    void paylinks.list().then((list) => alive && setItems(list))
    return () => {
      alive = false
    }
  }, [paylinks])

  const check = async () => {
    setChecking(true)
    try {
      const result = await paylinks.triage(fragment)
      setTriaged(result)
      setItems(await paylinks.list())
    } finally {
      setChecking(false)
    }
  }

  const rows = (items ?? []).filter((p) => !envFilter || p.envId === envFilter)

  const rowAction = (paylink: PaylinkAsset) => {
    if (paylink.status === "unclaimed" && paylink.role === "recipient") {
      return (
        <button
          type="button"
          className="rk-smallbtn"
          onClick={() => navigate(`/flow/paylink/${paylink.id}?exit=claim`)}
        >
          Claim
        </button>
      )
    }
    if (paylink.status === "expired" && paylink.role === "creator") {
      return (
        <button
          type="button"
          className="rk-smallbtn"
          onClick={() => navigate(`/flow/paylink/${paylink.id}?exit=refund`)}
        >
          Refund
        </button>
      )
    }
    return (
      <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
        Nothing to do
      </span>
    )
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Paylinks
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            A payment link that's stuck
          </span>
        </div>
      </div>

      <Card padding={20}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <span className="zkm-type-card-title">Check a paylink</span>
          <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: 0 }}>
            Paste the link itself. Whether it was claimed is a single instant check; the link's
            fragment already carries everything needed.
          </p>
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <div style={{ flex: 1 }}>
              <TextField
                value={fragment}
                onChange={setFragment}
                placeholder="https://paylink.zk.money/#…"
                onSubmit={check}
              />
            </div>
            <button
              type="button"
              className="rk-smallbtn"
              style={{ marginTop: 4 }}
              onClick={check}
              disabled={checking || !fragment.trim()}
            >
              {checking ? "Checking…" : "Check status"}
            </button>
          </div>
          {triaged && triaged.status === "claimed" && (
            <Callout tone="success" title="Already claimed">
              This link was claimed{triaged.claimedAt ? ` on ${formatDate(triaged.claimedAt)}` : ""}
              . Nothing to do; the money arrived.
            </Callout>
          )}
          {triaged && triaged.status === "unclaimed" && (
            <Callout
              tone="info"
              title={`Unclaimed: ${formatAmount(triaged.amount, triaged.tokenSymbol)} waiting`}
              action={
                <button
                  type="button"
                  className="rk-smallbtn"
                  onClick={() => navigate(`/flow/paylink/${triaged.id}?exit=claim`)}
                >
                  Claim it
                </button>
              }
            >
              The link is intact and claimable right now.
            </Callout>
          )}
          {triaged && triaged.status === "expired" && (
            <Callout
              tone="warning"
              title="Expired"
              action={
                <button
                  type="button"
                  className="rk-smallbtn"
                  onClick={() => navigate(`/flow/paylink/${triaged.id}?exit=refund`)}
                >
                  Refund it
                </button>
              }
            >
              The claim window has passed. If you created this link, the escrowed amount can be
              refunded with your tagging secret.
            </Callout>
          )}
        </div>
      </Card>

      <EnvFilterChips value={envFilter} onChange={setEnvFilter} />
      {items === null ? (
        <Shimmer>
          <Card padding={24} style={{ height: 160 }}>
            <span className="zkm-type-body">Looking for paylinks…</span>
          </Card>
        </Shimmer>
      ) : (
        <DataTable
          columns={[
            {
              key: "amount",
              header: "Amount",
              width: "100px",
              render: (p: PaylinkAsset) => (
                <span className="zkm-type-body-semi">{formatAmount(p.amount, p.tokenSymbol)}</span>
              ),
            },
            ...envColumns<PaylinkAsset>(manifest, expertMode),
            {
              key: "role",
              header: "Role",
              width: "125px",
              render: (p: PaylinkAsset) =>
                p.role === "creator" ? "Created by you" : "Sent to you",
            },
            {
              key: "status",
              header: "Status",
              width: "1fr",
              render: (p: PaylinkAsset) => PAYLINK_STATUS_LABELS[p.status],
            },
            {
              key: "lifecycle",
              header: "Progress",
              width: "120px",
              render: (p: PaylinkAsset) => <LifecyclePill state={p.lifecycle} />,
            },
            { key: "action", header: "", width: "100px", align: "right", render: rowAction },
          ]}
          rows={rows}
          rowKey={(p) => p.id}
          selectedKey={selectedItem}
          empty={
            <EmptyState
              icon="link"
              title="No paylinks found"
              body="Paste a link above to check it, or run a scan from Overview."
            />
          }
        />
      )}
    </div>
  )
}
