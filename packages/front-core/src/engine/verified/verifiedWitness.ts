import type { Address } from "viem"
import {
  readVerifiedWitness,
  type HeldWitness,
  type ObsidionWallet,
  type SentAuthorization,
} from "@obsidion/sdk"
import type { PageChainCore } from "../page/pageChain"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

/** The witness L1 holds for one sent authorization, keyed by its Operation. */
export type VerifiedWitnesses = (authorization: string) => QueryEntry<HeldWitness>

/**
 * The witness of each authorization `sentOf` rebuilds. Read again on each read until it is an
 * Outbox one, which holds until the deadline.
 */
export function verifiedWitness(
  page: { query: QueryFactory; chain: Pick<PageChainCore, "l1Client"> },
  deps: {
    wallet: Service<ObsidionWallet>
    sentOf(authorization: string, signal: AbortSignal): Promise<SentAuthorization>
  },
): VerifiedWitnesses {
  const rollup = page.query<[], Address>("verifiedRollup", {
    async load(signal) {
      const wallet = await deps.wallet.ready(signal)
      const { rollupAddress } = await wallet.node.getL1ContractAddresses()
      return rollupAddress.toString() as Address
    },
  })
  return page.query<[string], HeldWitness>("verifiedWitness", {
    async load(authorization, signal) {
      const [wallet, sent, address] = await Promise.all([
        deps.wallet.ready(signal),
        deps.sentOf(authorization, signal),
        rollup().read(signal),
      ])
      return readVerifiedWitness({
        chain: wallet.node,
        l1: { client: page.chain.l1Client(), rollup: address },
        sent,
      })
    },
    stale: 0,
    final: (held) => held.kind === "outbox",
  })
}
