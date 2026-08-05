import { Card, GradientText, ListRow } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import type { EnvScanSummary, Environment, RecoverableAsset } from "../domain"
import { envDisplayName, formatDate, shortAddress } from "../domain"
import { usePrefs } from "../state/PrefsProvider"
import {
  KIND_LABELS,
  KIND_TAB_PATHS,
  assetDetailPath,
  assetStatusLabel,
  assetTitle,
} from "./assetDisplay"
import { LifecycleBadge } from "./LifecycleBadge"
import { LifecyclePill } from "./LifecyclePill"

/**
 * Overview group header for one environment with funds: label + lifecycle badge, data source and
 * health, totals, recommended exit, then the found items deep-linking into their tabs.
 */
export function EnvHeaderCard({ env, summary }: { env: Environment; summary: EnvScanSummary }) {
  const navigate = useNavigate()
  const { expertMode } = usePrefs()

  const totals = Object.entries(summary.totalsByToken)
    .map(([symbol, amount]) => `${amount} ${symbol}`)
    .join(" · ")
  const live = env.lifecycle === "current" || env.lifecycle === "older"
  const source = live ? "live RPC" : "snapshot"
  const sourceHealth = live ? env.health.l1Rpc : env.health.snapshot
  const kinds = [...new Set(summary.items.map((i) => i.kind))]

  return (
    <Card padding={20}>
      <div className="rk-envcard__head">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <GradientText gradient="title" size={22}>
            {envDisplayName(env)}
          </GradientText>
          <LifecycleBadge
            lifecycle={env.lifecycle}
            detail={env.frozenAt ? formatDate(env.frozenAt) : undefined}
          />
        </div>
        <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
          {summary.items.length} item{summary.items.length === 1 ? "" : "s"} · {totals}
        </span>
      </div>
      <div className="rk-envcard__meta">
        <span>
          Data: {source}
          {sourceHealth !== "ok" && (
            <span style={{ color: "var(--accent-amber)" }}> ({sourceHealth})</span>
          )}
        </span>
        {env.checkpoint && <span>Checkpoint {shortAddress(env.checkpoint)}</span>}
        {expertMode && (
          <span className="rk-mono">
            {env.portalName} · {env.portalAddress}
          </span>
        )}
        <span>Recommended: {summary.recommendedExit}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 12 }}>
        {summary.items.map((item: RecoverableAsset) => (
          <div
            key={`${item.kind}-${item.id}`}
            role="button"
            tabIndex={0}
            style={{ cursor: "pointer" }}
            onClick={() => navigate(assetDetailPath(item))}
            onKeyDown={(e) => e.key === "Enter" && navigate(assetDetailPath(item))}
          >
            <ListRow
              title={assetTitle(item)}
              subtitle={assetStatusLabel(item)}
              trailing={<LifecyclePill state={item.lifecycle} />}
            />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 16, marginTop: 12 }}>
        {kinds.map((kind) => (
          <button
            key={kind}
            type="button"
            className="zkm-btn-reset rk-linkbtn"
            onClick={() => navigate(`${KIND_TAB_PATHS[kind]}?env=${env.id}`)}
          >
            View all in {KIND_LABELS[kind]}s ›
          </button>
        ))}
      </div>
    </Card>
  )
}
