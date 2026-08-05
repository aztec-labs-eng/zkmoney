/** Shared per-item lifecycle: every recoverable item moves through these states. */
export const ITEM_LIFECYCLE = ["found", "provable", "authorized", "submitted", "confirmed"] as const

export type ItemLifecycle = (typeof ITEM_LIFECYCLE)[number]

export const LIFECYCLE_LABELS: Record<ItemLifecycle, string> = {
  found: "Found",
  provable: "Provable",
  authorized: "Authorized",
  submitted: "Submitted",
  confirmed: "Confirmed",
}

export function nextLifecycle(state: ItemLifecycle): ItemLifecycle | null {
  const i = ITEM_LIFECYCLE.indexOf(state)
  return i < 0 || i === ITEM_LIFECYCLE.length - 1 ? null : ITEM_LIFECYCLE[i + 1]
}
