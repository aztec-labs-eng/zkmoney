import type { SipaPipelinePage } from "@obsidion/front-core"
import { l1PublicClient } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"

/** The page as the SIPA rail reads it: its config and chain reads, over the configured L1. */
export const sipaRailPage = ({ config, chain }: PageFacts): SipaPipelinePage => ({
  config,
  chain,
  client: () => l1PublicClient(config),
})
