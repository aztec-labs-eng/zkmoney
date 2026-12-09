import * as actual from "../../../src/session/useL1Wallet"
import { fixtureState } from "./control"

/**
 * The real hook over the demo page's fake wallet, which stands in for RainbowKit's picker: a
 * connect click connects the fake wallet instead of opening RainbowKit.
 */
export const useL1Wallet: typeof actual.useL1Wallet = (opts) => {
  const real = actual.useL1Wallet(opts)
  if (!fixtureState()) return real
  return { ...real, connect: async () => real.connectAnother() }
}
