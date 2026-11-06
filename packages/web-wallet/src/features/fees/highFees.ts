/** The fee reads behind Home's high-fee notices, each polled while its notice shows. */
import { Network } from "@obsidion/core/constants"
import { heldPoll, readyValue, type Resource } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

const HIGH_FEE_POLL_MS = 60_000

/** L1's gas price; zero on the sandbox, whose price says nothing about real fees. */
export function l1GasPrice(config: WebWalletConfig) {
  let client: ReturnType<typeof l1PublicClient> | undefined
  return heldPoll("l1GasPrice", {
    key: () => "l1",
    every: HIGH_FEE_POLL_MS,
    read: async () =>
      config.network === Network.SANDBOX ? 0n : (client ??= l1PublicClient(config)).getGasPrice(),
  })
}

/** Whether Aztec fees are above what the ClaimFPC sponsors. */
export const sponsoredFeeCap = (wallet: Resource<ObsidionWallet>) =>
  heldPoll("sponsoredFeeCap", {
    key: () => "l2",
    every: HIGH_FEE_POLL_MS,
    read: async (_, { signal }) => (await readyValue(wallet, signal)).sponsoredFeesAboveCap(),
  })
