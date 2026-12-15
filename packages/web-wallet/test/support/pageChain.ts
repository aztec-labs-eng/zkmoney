import { acrossEscrowFactory, acrossExit } from "@obsidion/config-client"
import { openPageChain, type PrimedReads } from "@obsidion/front-core"
import { createPageChain } from "@obsidion/wallet-features/flows/pageChain"
import type { WebWalletConfig } from "../../src/config/env"
import { l1PublicClient } from "../../src/config/oxideTuple"
import { testChain } from "./query"

/**
 * The web page's chain over `config`, on an engine chain core of its own and with the profile's
 * Across exit, as `openPage` builds it.
 * Its L1 client comes through the web's `config/oxideTuple` re-export, so a suite that mocks that
 * path still steers the chain's reads.
 */
export function testPageChain(config: WebWalletConfig, deps = testChain(), primed?: PrimedReads) {
  const client = () => l1PublicClient(config)
  return createPageChain(
    config,
    { ...deps, acrossExit, acrossEscrowFactory },
    openPageChain(
      config,
      { ...deps, client, liveProfilePortal: async () => config.oxideProfile.portal },
      undefined,
      primed,
    ),
  )
}
