import { StatusPill } from "@obsidion/web-ds"
import type { ItemLifecycle } from "../domain"
import { LIFECYCLE_LABELS } from "../domain"

const THEME: Record<ItemLifecycle, { icon: string; color: string }> = {
  found: { icon: "search", color: "var(--text-secondary)" },
  provable: { icon: "check", color: "var(--accent-bluegrey)" },
  authorized: { icon: "key", color: "var(--accent-gold)" },
  submitted: { icon: "hourglass", color: "var(--accent-amber)" },
  confirmed: { icon: "check-circle", color: "var(--accent-green)" },
}

/** Compact single-state pill for list rows; the full strip is ItemLifecycleTrail. */
export function LifecyclePill({ state }: { state: ItemLifecycle }) {
  const theme = THEME[state]
  return (
    <StatusPill
      label={LIFECYCLE_LABELS[state]}
      icon={theme.icon}
      iconColor={theme.color}
      labelColor={theme.color}
    />
  )
}
