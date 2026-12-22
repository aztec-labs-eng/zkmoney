import * as actual from "../../../../wallet-features/src/flows/paylink/usePolledChainSeconds"
import { fixtureState } from "./control"
export * from "../../../../wallet-features/src/flows/paylink/usePolledChainSeconds"
export const usePolledChainSeconds: typeof actual.usePolledChainSeconds = (session, on = true) => {
  const read = actual.usePolledChainSeconds(session, on)
  return fixtureState() ? Math.floor(Date.now() / 1000) : read
}
