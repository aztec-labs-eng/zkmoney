import * as actual from "../../../../wallet-features/src/flows/paylink/usePolledChainSeconds"
import { fixtureState } from "./control"
export * from "../../../../wallet-features/src/flows/paylink/usePolledChainSeconds"
/**
 * With a flow fixture the chain reads as the capture's fixed clock, even where the capture never
 * builds the paylink services that would switch the poll on, so a creator's unclaimed link offers
 * its recovery as it does once the wallet has read the L2 tip.
 */
export const usePolledChainSeconds: typeof actual.usePolledChainSeconds = (session, on = true) => {
  const read = actual.usePolledChainSeconds(session, on)
  return fixtureState() ? Math.floor(Date.now() / 1000) : read
}
