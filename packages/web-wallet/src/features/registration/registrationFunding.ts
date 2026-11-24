import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  memoryStore,
  registrationFunding,
  type FundingRead,
  type PendingRegistrationRecord,
  type QueryState,
  type RegistrationFunding,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { readFundingTransfers } from "@obsidion/sdk"
import type { PageFacts } from "../../session/pageChain"
import { l1PublicClient } from "../../config/oxideTuple"
import { useSession } from "../../session/session"
import { sipaFundingTokens } from "../sipa/loadDepositFacts"

const UNREAD = memoryStore<QueryState<RegistrationFunding | null>>({
  status: "pending",
  refreshing: false,
}).readonly

/** Reads the address's funding from every accepted token's Transfer logs. */
export const chainFunding =
  (page: () => PageFacts): FundingRead =>
  async (token, sipa) => {
    const c = page().config
    const client = l1PublicClient(c)
    const tokens = await sipaFundingTokens(
      page(),
      { address: token, symbol: WALLET_TOKEN_SYMBOL, decimals: tokenDecimalsForNetwork(c.network) },
      "registration",
    )
    const perToken = await Promise.all(
      tokens.map((t) => readFundingTransfers(client, t.address, sipa)),
    )
    return registrationFunding(tokens, perToken)
  }

/**
 * Who funded the SIPA, with which token and tx and how much, read from the accepted tokens'
 * Transfer logs: the record only stamps the hash, and only once a tick has seen the deposit.
 *
 * Undefined while the read is out or has failed, so a gross priced off it waits rather than
 * reading as nothing funded; null once the read lands on an address nothing has reached.
 */
export function useFundingTransfer(record: PendingRegistrationRecord | null) {
  const { fundingTransfers } = useSession()
  const funding = useStore(record ? fundingTransfers.of(record) : UNREAD)
  return funding.status === "ready" ? funding.value : undefined
}
