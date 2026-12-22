import { openPageChain, type PrimedReads } from "@obsidion/front-core"
import { createPageChain } from "@obsidion/wallet-features/flows/pageChain"
import type { WebWalletConfig } from "../../src/config/env"
import { l1PublicClient } from "../../src/config/oxideTuple"
import { testChain } from "./query"

export function testPageChain(config: WebWalletConfig, deps = testChain(), primed?: PrimedReads) {
  const client = () => l1PublicClient(config)
  return createPageChain(
    config,
    deps,
    openPageChain(
      config,
      { ...deps, client, liveProfilePortal: async () => config.oxideProfile.portal },
      undefined,
      primed,
    ),
  )
}
