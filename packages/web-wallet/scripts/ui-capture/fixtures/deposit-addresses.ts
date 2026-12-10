import * as actual from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { fixtureState, operation, pause } from "./control"
import { SIPA } from "./data"
import { desktopState, nextAddress } from "./desktop"
export * from "@obsidion/wallet-features/flows/deposit/sipaAddresses"

const address = { address: SIPA, name: "demo.sandbox.oxide" }

export const createSipaAddresses: typeof actual.createSipaAddresses = (deps) => {
  const real = actual.createSipaAddresses(deps)
  return {
    ...real,
    depositAddress: async (tag, opts) => {
      if (!fixtureState()) return real.depositAddress(tag, opts)
      if (desktopState()) {
        await pause(300)
        return { ...address, address: nextAddress() }
      }
      opts?.onStage?.("resolving")
      await operation("deposit-address")
      return address
    },
    requestAddress: async () =>
      fixtureState()
        ? { address: SIPA, day: Math.floor(Date.now() / 86_400_000) }
        : real.requestAddress(),
  }
}
