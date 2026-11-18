import type { ContractService } from "@obsidion/contracts"
import {
  readPayDetails,
  type FoundPayDetails,
  type QueryEntry,
  type QueryFactory,
  type Service,
} from "@obsidion/front-core"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { bundledLinkLocator } from "@obsidion/sdk"
import { hexToBytes, type Hex } from "viem"

/**
 * A requester's pay-details record by the seed a request link carries (0x-hex), read through the
 * page's node. A browser with no account has no contract service; the bundled locator still finds it.
 */
export function payDetailsReads(
  query: QueryFactory,
  node: () => Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: Service<ContractService>,
): (seed: string) => QueryEntry<FoundPayDetails | null> {
  return query<[string], FoundPayDetails | null>("payDetails", {
    load: (seed) => {
      const state = contractService.get()
      const locator = state.status === "ready" ? state.value : bundledLinkLocator
      return readPayDetails(node(), locator, hexToBytes(seed as Hex))
    },
  })
}
