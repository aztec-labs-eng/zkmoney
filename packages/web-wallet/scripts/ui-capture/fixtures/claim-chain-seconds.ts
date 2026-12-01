import * as actual from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"

/**
 * The chain time the claim sheet and a paylink's details read while a fixture is active, as the
 * capture node's tip would read.
 */
export const usePolledChainSeconds: typeof actual.usePolledChainSeconds = (session, on) => {
  const polled = actual.usePolledChainSeconds(session, on)
  return fixtureState() && on !== false ? Math.floor(Date.now() / 1000) : polled
}
