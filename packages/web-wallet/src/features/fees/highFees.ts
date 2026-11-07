import { Network } from "@obsidion/core/constants"
import {
  memoryStore,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

const POLL_MS = 60_000
/** A read the notice never makes. */
const UNREAD: ReadonlyStore<QueryState<never>> = memoryStore({
  status: "pending",
} as const).readonly

export type HighFees = ReturnType<typeof highFees>

/** The fee reads Home warns on, each read every minute while a notice subscribes. */
export function highFees(query: QueryFactory, config: WebWalletConfig) {
  let client: ReturnType<typeof l1PublicClient> | undefined
  const caps = new WeakMap<ObsidionWallet, QueryEntry<boolean>>()
  return {
    /** L1 gas price in wei; never read on the sandbox, whose price says nothing about real fees. */
    gasPrice:
      config.network === Network.SANDBOX
        ? UNREAD
        : query("l1GasPrice", {
            load: () => (client ??= l1PublicClient(config)).getGasPrice(),
            poll: POLL_MS,
          })(),
    /** Whether Aztec fees are above what the ClaimFPC sponsors; unread until the wallet is up. */
    aboveCap: (wallet: ObsidionWallet | undefined): ReadonlyStore<QueryState<boolean>> => {
      if (!wallet) return UNREAD
      let cap = caps.get(wallet)
      const load = () => wallet.sponsoredFeesAboveCap()
      if (!cap) caps.set(wallet, (cap = query("sponsoredFeeCap", { load, poll: POLL_MS })()))
      return cap
    },
  }
}
