import * as actual from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"

export const usePolledChainSeconds: typeof actual.usePolledChainSeconds = (session, on) => {
  const polled = actual.usePolledChainSeconds(session, on)
  return fixtureState() && on !== false ? Math.floor(Date.now() / 1000) : polled
}
