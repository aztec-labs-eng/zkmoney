import type { RingPhase } from "../RingLoader/RingLoader"

export function shownRing(landed: RingPhase, target: RingPhase): RingPhase {
  const holds = landed === "bridging" || (landed === "arriving" && target !== "bridging")
  return holds ? landed : target
}
