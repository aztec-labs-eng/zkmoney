import { createPublicClient, http, type PublicClient } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries } from "../../src/engine"

/**
 * A page's chain deps: a query factory over its own timers, always visible, and an L1 client at
 * `l1RpcUrl` that batches its calls, as the wallet's does.
 */
export const chainDeps = (l1RpcUrl = "http://l1.test") => ({
  query: queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  }),
  client: () => createPublicClient({ transport: http(l1RpcUrl, { batch: true }) }) as PublicClient,
})
