import { SettingsRow } from "@obsidion/web-ds"
import type { OhttpConfig } from "../../config/env"
import copy from "../relay.copy"
import styles from "./RelayRow.module.css"

/** The relay a build's requests go through; nothing on a build that goes direct. */
export function RelayRow({
  ohttp,
}: {
  ohttp: Pick<OhttpConfig, "relayName" | "degraded"> | undefined
}) {
  if (!ohttp) return null
  const label = copy.labels[ohttp.relayName] ?? ohttp.relayName
  if (!ohttp.degraded) {
    const name = <span className="ww-settings__trailing">{label}</span>
    return <SettingsRow icon="lock-shield" label={copy.row} trailing={name} />
  }
  return (
    <SettingsRow
      icon="shield-exclamation"
      label={copy.row}
      className="ww-settings__described"
      description={
        <>
          <span>{label}</span>
          <span data-testid="relay-degraded">{copy.degradedDetail}</span>
        </>
      }
      trailing={<span className={`ww-settings__trailing ${styles.degraded}`}>{copy.degraded}</span>}
    />
  )
}
