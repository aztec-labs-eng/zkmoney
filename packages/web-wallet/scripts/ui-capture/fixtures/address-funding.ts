import * as actual from "../../../src/features/deposit/useAddressFunding"
import { fixtureState } from "./control"
import { SIPA } from "./data"
export type { AddressFunding } from "../../../src/features/deposit/useAddressFunding"
/** The seeded address holds nothing, or the short registration deposit; any other address reads for real. */
export const useAddressFunding: typeof actual.useAddressFunding = (params) => {
  const seeded = fixtureState() && params.address?.toLowerCase() === SIPA.toLowerCase()
  const observed = actual.useAddressFunding({
    ...params,
    enabled: params.enabled !== false && !seeded,
  })
  if (!seeded) return observed
  const short = new URLSearchParams(location.search).get("registrationFixture") === "short"
  return {
    ...observed,
    balance: short ? 2n * 10n ** 18n : 0n,
    token: short ? params.tokens?.[0].address : undefined,
    lastCheckedAt: Date.now() - 3_000,
  }
}
