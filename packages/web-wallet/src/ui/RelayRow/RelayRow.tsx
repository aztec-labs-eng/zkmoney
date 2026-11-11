import { SettingsRow, StatusBadge } from "@obsidion/web-ds"
import type { OhttpConfig } from "../../config/env"
import copy from "../relay.copy"

/** The relay a build's requests go through; nothing on a build that goes direct. No off switch. */
export function RelayRow({
  ohttp,
}: {
  ohttp: Pick<OhttpConfig, "relayName" | "degraded"> | undefined
}) {
  if (!ohttp) return null
  if (!ohttp.degraded) {
    const name = <span className="ww-settings__trailing">{ohttp.relayName}</span>
    return <SettingsRow icon="lock-shield" label={copy.row} trailing={name} />
  }
  return (
    <SettingsRow
      icon="shield-exclamation"
      label={copy.row}
      className="ww-settings__described"
      description={
        <>
          <span>{ohttp.relayName}</span>
          <span data-testid="relay-degraded">{copy.degradedDetail}</span>
        </>
      }
      trailing={<StatusBadge label={copy.degraded} badgeStyle="failed" />}
    />
  )
}
