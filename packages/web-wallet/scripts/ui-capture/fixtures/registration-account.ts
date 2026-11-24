import * as actual from "@obsidion/wallet-features/engine/onboarding/tagClaim"
import { fixtureState, pause } from "./control"
export * from "@obsidion/wallet-features/engine/onboarding/tagClaim"

export const getClaimStatus: typeof actual.getClaimStatus = async (...args) => {
  if (!fixtureState()) return actual.getClaimStatus(...args)
  await pause()
  return "reserved"
}
