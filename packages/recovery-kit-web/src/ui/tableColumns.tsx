import type { DataTableColumn } from "@obsidion/web-ds"
import { Icon } from "@obsidion/web-ds"
import { shortAddress } from "../domain"
import type { ManifestService } from "../services/types"
import { ENV_LIFECYCLE_THEME } from "./LifecycleBadge"

/**
 * The two identifying environment columns every asset table carries: rollup version and portal.
 * Two portals can share a rollup version, so neither column alone identifies the environment.
 */
export function envColumns<Row extends { envId: string }>(
  manifest: ManifestService,
  expertMode: boolean,
): DataTableColumn<Row>[] {
  return [
    {
      key: "version",
      header: "Version",
      width: "80px",
      render: (row) => {
        const env = manifest.environment(row.envId)
        if (!env) return row.envId
        const theme = ENV_LIFECYCLE_THEME[env.lifecycle]
        return (
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            title={theme.label}
          >
            {env.rollupVersion}
            <Icon name={theme.icon} size={12} color={theme.color} />
          </span>
        )
      },
    },
    {
      key: "portal",
      header: "Portal",
      width: "170px",
      render: (row) => {
        const env = manifest.environment(row.envId)
        if (!env) return "?"
        return (
          <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span>{env.portalName}</span>
            {env.portalLabel && (
              <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                {env.portalLabel}
              </span>
            )}
            {expertMode && <span className="rk-mono">{shortAddress(env.portalAddress)}</span>}
          </span>
        )
      },
    },
  ]
}
