/** The page's ClaimFPC refuel check; front-core's `fpcRefuels` task runs the checks a session owes. */
import { createPublicClient } from "viem"
import { service, type Service } from "@obsidion/front-core"
import { FpcRefuelService, type ObsidionWallet } from "@obsidion/sdk"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../../config/env"

/** The page's refuel check over its wallet. */
export const pageFpcRefuel = (
  wallet: Service<ObsidionWallet>,
  config: WebWalletConfig,
): Service<FpcRefuelService> =>
  service(
    "fpcRefuel",
    { from: [wallet], retry: "manual" },
    async ([w]) =>
      new FpcRefuelService(
        w,
        w.node,
        createPublicClient({ chain: l1ChainFor(config.l1ChainId), transport: l1Transport(config) }),
        { threshold: config.fpcRefuelThreshold },
      ),
  )
