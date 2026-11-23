import { FpcRefuelService, type ObsidionWallet } from "@obsidion/sdk"
import { service, type Service } from "../runtime/service"

/** The page's refuel check over its wallet, with the L1 client the check reads and its threshold. */
export const pageFpcRefuel = (
  wallet: Service<ObsidionWallet>,
  l1: { publicClient: () => ConstructorParameters<typeof FpcRefuelService>[2]; threshold: bigint },
): Service<FpcRefuelService> =>
  service(
    "fpcRefuel",
    { from: [wallet], retry: "manual" },
    async ([w]) => new FpcRefuelService(w, w.node, l1.publicClient(), { threshold: l1.threshold }),
  )
