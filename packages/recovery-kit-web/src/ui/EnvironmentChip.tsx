import { StatusPill } from "@obsidion/web-ds"
import type { EnvironmentId } from "../domain"
import { envDisplayName } from "../domain"
import { useServices } from "../services/ServicesContext"
import { ENV_LIFECYCLE_THEME } from "./LifecycleBadge"

/**
 * Compact environment pill for asset rows and flow headers: "v5 · before 12 Jan 2026" with the
 * lifecycle glyph. Portal internals stay in the title tooltip (and expert-mode rows elsewhere).
 */
export function EnvironmentChip({ envId }: { envId: EnvironmentId }) {
  const { manifest } = useServices()
  const env = manifest.environment(envId)
  if (!env) return <StatusPill label={envId} />
  const theme = ENV_LIFECYCLE_THEME[env.lifecycle]
  return (
    <span title={`${env.portalName} · ${env.portalAddress}`}>
      <StatusPill label={envDisplayName(env)} icon={theme.icon} iconColor={theme.color} />
    </span>
  )
}
