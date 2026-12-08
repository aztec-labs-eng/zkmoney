import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import * as actual from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { fixtureState, operation, pause } from "./control"
import { SIPA } from "./data"
import { desktopState, nextPooledAddress } from "./desktop"
export * from "@obsidion/wallet-features/flows/deposit/sipaAddresses"

const address = { address: SIPA, name: "demo.sandbox.oxide" }

export const createSipaAddresses: typeof actual.createSipaAddresses = (deps) => {
  const real = actual.createSipaAddresses(deps)
  function depositAddress(tag: string, opts: { rail: "verified" }): Promise<DepositAddress | null>
  function depositAddress(tag: string, opts?: actual.MainRailOptions): Promise<DepositAddress>
  async function depositAddress(
    tag: string,
    opts?: actual.MainRailOptions | { rail: "verified" },
  ): Promise<DepositAddress | null> {
    if (opts?.rail === "verified") return real.depositAddress(tag, opts)
    if (!fixtureState()) return real.depositAddress(tag, opts)
    if (desktopState()) {
      await pause(300)
      return { ...address, address: nextPooledAddress() }
    }
    opts?.onStage?.("resolving")
    await operation("deposit-address")
    return address
  }
  return {
    ...real,
    depositAddress,
    readyAddress: async (maxAgeMs) =>
      fixtureState()
        ? { address: SIPA, day: Math.floor(Date.now() / 86_400_000) }
        : real.readyAddress(maxAgeMs),
  }
}
