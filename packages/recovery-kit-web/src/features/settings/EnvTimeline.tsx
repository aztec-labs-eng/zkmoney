import { useState } from "react"
import { GlassRowCard } from "@obsidion/web-ds"
import type { Environment } from "../../domain"
import { formatDate } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { LifecycleBadge } from "../../ui/LifecycleBadge"
import { EnvDetailModal } from "./EnvDetailModal"

/**
 * The version timeline (v4 -> v5 -> v5 portal update -> v6): one row per manifest history entry,
 * each opening its endpoint overrides. This is where old-version and post-freeze recovery lives.
 */
export function EnvTimeline() {
  const { manifest } = useServices()
  const [openEnv, setOpenEnv] = useState<Environment | null>(null)

  return (
    <>
      <GlassRowCard rowSpacing={14}>
        {manifest.environments().map((env) => (
          <div
            key={env.id}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
              <span className="zkm-type-card-title">{env.rollupVersion}</span>
              <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
                {env.portalName}
                {env.portalLabel ? ` · ${env.portalLabel}` : ""}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <LifecycleBadge
                lifecycle={env.lifecycle}
                detail={env.frozenAt ? formatDate(env.frozenAt) : undefined}
              />
              <button type="button" className="rk-smallbtn" onClick={() => setOpenEnv(env)}>
                Endpoints
              </button>
            </div>
          </div>
        ))}
      </GlassRowCard>
      <EnvDetailModal env={openEnv} onClose={() => setOpenEnv(null)} />
    </>
  )
}
