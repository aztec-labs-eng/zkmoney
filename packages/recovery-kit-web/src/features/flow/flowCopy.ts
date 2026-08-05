import type { FlowPlan } from "../../domain"

export const FLOW_STEPS = ["Prepare", "Review", "Sign", "Track"] as const

/** Fake-but-stable calldata for the expert-mode reveal. */
export function mockCalldata(plan: FlowPlan): string {
  const hex = Array.from(`${plan.action.assetKind}:${plan.action.assetId}`)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
  return `0xa9059cbb${hex.padEnd(64, "0").slice(0, 64)}`
}
