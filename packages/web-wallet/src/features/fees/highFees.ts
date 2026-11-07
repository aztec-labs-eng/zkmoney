import { Network } from "@obsidion/core/constants"
import type { QueryEntry, QueryFactory } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

const POLL_MS = 60_000

export type HighFees = ReturnType<typeof highFees>

/** The fee reads Home warns on, each read every minute while a notice subscribes. */
export function highFees(query: QueryFactory, config: WebWalletConfig) {
  let client: ReturnType<typeof l1PublicClient> | undefined
  const caps = new WeakMap<ObsidionWallet, QueryEntry<boolean>>()
  return {
    /** L1 gas price in wei; none on the sandbox, whose price says nothing about real fees. */
    gasPrice:
      config.network === Network.SANDBOX
        ? undefined
        : query("l1GasPrice", {
            load: () => (client ??= l1PublicClient(config)).getGasPrice(),
            poll: POLL_MS,
          })(),
    /** Whether Aztec fees are above what the ClaimFPC sponsors. */
    aboveCap: (wallet: ObsidionWallet) => {
      let cap = caps.get(wallet)
      const load = () => wallet.sponsoredFeesAboveCap()
      if (!cap) caps.set(wallet, (cap = query("sponsoredFeeCap", { load, poll: POLL_MS })()))
      return cap
    },
  }
}
