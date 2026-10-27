import type { localVerdict } from "./freshAddressCheck"

/** Clear, a weak link, a direct link to the user's deposit, or a read that could not tell. */
export type RingTone = "clear" | "weak" | "direct" | "unknown"

/** The ring's three segments, clockwise from the top, each answered for one address. */
export interface PrivacyRing {
  /** Linked to you: a deposit from it links directly, a withdrawal to it weakly. */
  linked: RingTone
  /** Onchain activity: an address with history has something to link to. */
  activity: RingTone
  /** Public identity: an ENS name, an exchange or a known app says who receives. */
  identity: RingTone
}

export type PrivacyLevel =
  | "Fully private"
  | "Highly private"
  | "Partly private"
  | "Low privacy"
  | "Exposed"

/** `activity` is undefined when the chain read did not answer. */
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

const LEVELS: PrivacyLevel[] = ["Low privacy", "Partly private", "Highly private", "Fully private"]

/** Any direct link exposes the address; otherwise each clear segment raises the level by one. */
export function privacyLevel(ring: PrivacyRing): PrivacyLevel {
  const tones = [ring.linked, ring.activity, ring.identity]
  if (tones.includes("direct")) return "Exposed"
  return LEVELS[tones.filter((tone) => tone === "clear").length]!
}
