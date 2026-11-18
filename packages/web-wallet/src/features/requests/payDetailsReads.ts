import type { ContractService } from "@obsidion/contracts"
import {
  payDetailsLinkKey,
  rebuildPayDetails,
  readPayDetails,
  task,
  type FieldLike,
  type FoundPayDetails,
  type PayDetailsStore,
  type QueryEntry,
  type QueryFactory,
  type Service,
  type Task,
} from "@obsidion/front-core"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { bundledLinkLocator, type ObsidionWallet } from "@obsidion/sdk"
import { hexToBytes, type Hex } from "viem"

/** A failed read of the chain tries again after a minute, backing off to an hour. */
const REBUILD_BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * Reads the account's pay-details record into its Store once per session: the details a new device
 * has never seen, or an edit made on another one.
 */
export function payDetailsRebuild(deps: {
  wallet: Service<Pick<ObsidionWallet, "node">>
  contractService: Service<ContractService>
  payDetails: Pick<PayDetailsStore, "apply">
  secretKey: () => Promise<FieldLike | undefined>
}): Task {
  return task("payDetailsRebuild", {
    needs: { wallet: deps.wallet, contractService: deps.contractService },
    after: { historyAtHead: true },
    every: "once",
    backoff: REBUILD_BACKOFF,
    run: async ({ wallet, contractService }) => {
      const secret = await deps.secretKey()
      if (!secret) return
      await rebuildPayDetails({
        node: wallet.node,
        locator: contractService,
        seed: payDetailsLinkKey(secret).seed,
        store: deps.payDetails,
      })
    },
  })
}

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
