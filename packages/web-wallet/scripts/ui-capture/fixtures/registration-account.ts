import * as actual from "@zkmoney/wallet-features/flows/onboarding/tagClaim"
import { fixtureState, pause } from "./control"
export * from "@zkmoney/wallet-features/flows/onboarding/tagClaim"

export const getClaimStatus: typeof actual.getClaimStatus = async (...args) => {
  if (!fixtureState()) return actual.getClaimStatus(...args)
  await pause()
  return "reserved"
}
