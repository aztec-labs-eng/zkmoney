import type { localVerdict } from "./addressFacts"

export type RingTone = "clear" | "weak" | "direct" | "unknown"

export interface PrivacyRing {
  linked: RingTone
  activity: RingTone
  identity: RingTone
}

export type PrivacyLevel = "High" | "Medium" | "Low"

export function privacyRing({
  local,
  activity,
  named,
}: {
  local: ReturnType<typeof localVerdict>
  activity: boolean | undefined
  named: boolean
}): PrivacyRing {
  return {
    linked: local?.kind === "linked-deposit" ? "direct" : local ? "weak" : "clear",
    activity: activity === undefined ? "unknown" : activity ? "weak" : "clear",
    identity: named ? "weak" : "clear",
  }
}

export function privacyLevel(ring: PrivacyRing): PrivacyLevel {
  const tones = [ring.linked, ring.activity, ring.identity]
  if (tones.includes("direct")) return "Low"
  return tones.every((tone) => tone === "clear") ? "High" : "Medium"
}

export function privacyHeadline(ring: PrivacyRing): {
  line: "deposited" | "withdrew" | "transactions" | "named" | "unknown" | "clear"
  tone: RingTone
} {
  if (ring.linked === "direct") return { line: "deposited", tone: "direct" }
  if (ring.linked === "weak") return { line: "withdrew", tone: "weak" }
  if (ring.activity === "weak") return { line: "transactions", tone: "weak" }
  if (ring.identity === "weak") return { line: "named", tone: "weak" }
  if (ring.activity === "unknown") return { line: "unknown", tone: "unknown" }
  return { line: "clear", tone: "clear" }
}
