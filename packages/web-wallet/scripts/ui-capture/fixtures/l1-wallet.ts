import * as actual from "../../../src/session/useL1Wallet"
import { fixtureState } from "./control"

export const useL1Wallet: typeof actual.useL1Wallet = (opts) => {
  const real = actual.useL1Wallet(opts)
  if (!fixtureState()) return real
  return { ...real, connect: async () => real.connectAnother() }
}
