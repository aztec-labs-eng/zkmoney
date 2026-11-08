/**
 * Post-tx ClaimFPC top-up trigger. Every sponsored gateway calls `maybeRefuelFpc` from its tail,
 * strictly after its own send resolved (the wallet serializes local proving). The service does the
 * real work — threshold check, L1 skim-deposit discovery, the `refuel` send — and debounces
 * internally, so call sites stay one fire-and-forget line. Nothing here may throw into a user flow.
 */
import { createPublicClient } from "viem"
import { service, valueOf, type Service, type ServiceInput } from "@obsidion/front-core"
import {
  FpcRefuelService,
  type ContractService,
  type FpcRefuelTarget,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../../config/env"
import type { Session } from "../../session/session"

/** The page's one refuel service over its wallet and contracts; it debounces across flows. */
export const pageFpcRefuel = (
  wallet: ServiceInput<ObsidionWallet>,
  contractService: ServiceInput<ContractService>,
  config: WebWalletConfig,
): Service<FpcRefuelService> =>
  service(
    "fpcRefuel",
    { from: [wallet, contractService], retry: "manual" },
    async ([w, cs]) =>
      new FpcRefuelService(
        w,
        w.node,
        () => resolveFpc(cs),
        createPublicClient({ chain: l1ChainFor(config.l1ChainId), transport: l1Transport(config) }),
        { threshold: config.fpcRefuelThreshold },
      ),
  )

async function resolveFpc(contractService: ContractService): Promise<FpcRefuelTarget | undefined> {
  const address = await contractService.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
  if (!address) return undefined
  const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc, address)
  return { address, artifact }
}

export function maybeRefuelFpc(deps: {
  session: Pick<Session, "page">
  /**
   * The FPC that sponsored the flow — each portal generation's L1 funder deposits to its own
   * FPC, so a retired-generation sponsor refuels its own instance. Omitted: the current one.
   */
  fpc?: FpcRefuelTarget
}): void {
  const refuel = valueOf(deps.session.page.fpcRefuel)
  // Never rejects.
  if (refuel) void refuel.maybeRefuel(deps.fpc)
}
