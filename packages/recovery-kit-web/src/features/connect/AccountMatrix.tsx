import { GlassRowCard, Icon } from "@obsidion/web-ds"
import type { ConnectedAccount } from "../../domain"
import { shortAddress } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { EnvironmentChip } from "../../ui/EnvironmentChip"

/** Post-connect check result: which environments this credential's derived addresses exist on. */
export function AccountMatrix({ account }: { account: ConnectedAccount }) {
  const { manifest } = useServices()
  const foundVersions = [
    ...new Set(
      account.matrix
        .filter((entry) => entry.found)
        .map((entry) => manifest.environment(entry.envId)?.rollupVersion ?? entry.envId),
    ),
  ]

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <span className="zkm-type-section">Found your account on {foundVersions.join(" and ")}</span>
      <GlassRowCard rowSpacing={12}>
        {account.matrix.map((entry) => (
          <div
            key={entry.envId}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              opacity: entry.found ? 1 : 0.5,
            }}
          >
            <EnvironmentChip envId={entry.envId} />
            <span className="rk-mono">{shortAddress(entry.address)}</span>
            {entry.found ? (
              <span
                className="zkm-type-caption"
                style={{
                  color: "var(--accent-green)",
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Icon name="check-circle" size={14} color="var(--accent-green)" /> Found
              </span>
            ) : (
              <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
                Nothing here
              </span>
            )}
          </div>
        ))}
      </GlassRowCard>
      <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
        The scan will cover every environment where your account exists.
      </span>
    </div>
  )
}
