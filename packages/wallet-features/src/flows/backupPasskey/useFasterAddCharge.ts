import {
  backupAddCharge,
  UNREAD,
  type ChainFacts,
  type FasterWithdrawal,
  type PageChainConfig,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { Address } from "viem"

/** What a faster add charges the session's allowance; undefined until Main's token is read. */
export function useFasterAddCharge(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "feeTokenBridgeTuple">
  },
  active: boolean,
): (offer: FasterWithdrawal) => bigint | undefined {
  const tuple = useStore(active ? page.chain.feeTokenBridgeTuple : UNREAD)
  const token = tuple.status === "ready" ? tuple.value.token : undefined
  return ({ relay, latencyTip }) =>
    token === undefined
      ? undefined
      : backupAddCharge(
          relay,
          { chainId: BigInt(page.config.l1ChainId), token: token as Address },
          latencyTip,
        )
}
