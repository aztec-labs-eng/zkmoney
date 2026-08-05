import { StatusPill } from "@obsidion/web-ds"
import type { EnvLifecycle } from "../domain"

export const ENV_LIFECYCLE_THEME: Record<
  EnvLifecycle,
  { icon: string; color: string; label: string }
> = {
  current: { icon: "check-circle", color: "var(--accent-green)", label: "Current" },
  older: { icon: "clock", color: "var(--accent-amber)", label: "Older, still live" },
  frozen: { icon: "diamond", color: "var(--accent-bluegrey)", label: "Frozen" },
  archived: { icon: "tray-deposit", color: "var(--text-secondary)", label: "Archived" },
}

/** Environment lifecycle badge: Current / Older / Frozen / Archived with its status glyph. */
export function LifecycleBadge({
  lifecycle,
  detail,
}: {
  lifecycle: EnvLifecycle
  detail?: string
}) {
  const theme = ENV_LIFECYCLE_THEME[lifecycle]
  return (
    <StatusPill
      label={detail ? `${theme.label} · ${detail}` : theme.label}
      icon={theme.icon}
      iconColor={theme.color}
      labelColor={theme.color}
    />
  )
}
