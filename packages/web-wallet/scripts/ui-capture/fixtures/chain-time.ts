import * as actual from "../../../src/features/paylink/chainTime"
import { fixtureState } from "./control"
export * from "../../../src/features/paylink/chainTime"
/**
 * With a flow fixture the chain reads as the capture's fixed clock, even where the capture never
 * builds the paylink services that would switch the poll on, so a creator's unclaimed link offers
 * its recovery as it does once the wallet has read the L2 tip.
 */
export const usePolledChainSeconds: typeof actual.usePolledChainSeconds = (on = true) => {
  const read = actual.usePolledChainSeconds(on)
  return fixtureState() ? Math.floor(Date.now() / 1000) : read
}
