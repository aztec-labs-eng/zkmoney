import { useEffect, useState } from "react"
import type { Address } from "viem"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  inRowUnits,
  resource,
  useResource,
  type PendingRegistrationRecord,
  type Resource,
  type SipaFundingToken,
} from "@obsidion/front-core"
import { readFundingTransfers, type SipaFundingTransfer } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { sipaFundingTokens } from "../sipa/loadDepositFacts"

export interface RegistrationFunding {
  from: Address
  txHash: string
  /** The token the first transfer in carried; `from`/`txHash` pin that transfer (the funder). */
  token: SipaFundingToken
  /** Total funded in `token`, its base units. */
  amount: bigint
  /** Total funded across every accepted token, in fee-token units: what the credit maths price. */
  normalized: bigint
}

/**
 * Funding from every accepted token's Transfer logs, `tokens[0]` the fee token: the earliest
 * transfer names the funder and the token, each token's transfers are summed, and the sums are
 * scaled into fee-token units (mainnet stables swap ~1:1). Null when nothing has reached the address.
 */
export function registrationFunding(
  tokens: readonly SipaFundingToken[],
  perToken: readonly (readonly SipaFundingTransfer[])[],
): RegistrationFunding | null {
  let first: SipaFundingTransfer | undefined
  let at = 0
  for (let i = 0; i < perToken.length; i++) {
    const head = perToken[i][0]
    // List order breaks a tie on block number.
    if (head && (!first || head.blockNumber < first.blockNumber)) {
      first = head
      at = i
    }
  }
  if (!first) return null
  const totals = perToken.map((ts) => ts.reduce((sum, t) => sum + t.amount, 0n))
  return {
    from: first.from,
    txHash: first.txHash,
    token: tokens[at],
    amount: totals[at],
    normalized: totals.reduce((sum, total, i) => sum + inRowUnits(total, tokens[i], tokens[0]), 0n),
  }
}

/** Five retries, 24 s apart so a struggling RPC rests, then the read waits for `retry()`. */
const FUNDING_BACKOFF = { baseMs: 24_000, maxMs: 24_000, retries: 5 }

/** One address's funding read, retried on `FUNDING_BACKOFF`; its owner closes it. */
export function fundingTransferRead(
  read: () => Promise<RegistrationFunding | null>,
): Resource<RegistrationFunding | null> {
  return resource("fundingTransfer", { from: [], backoff: FUNDING_BACKOFF }, read)
}

async function readFunding(token: Address, sipa: Address): Promise<RegistrationFunding | null> {
  const config = getConfig()
  const client = l1PublicClient(config)
  const tokens = await sipaFundingTokens(
    config,
    {
      address: token,
      symbol: WALLET_TOKEN_SYMBOL,
      decimals: tokenDecimalsForNetwork(config.network),
    },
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
 * reading as nothing funded; null once the read lands on an address nothing has reached. The read
 * closes with its user.
 */
export function useFundingTransfer(record: PendingRegistrationRecord | null) {
  const token = record?.depositToken as Address | undefined
  const sipa = record?.sipaAddress as Address | undefined
  const [read, setRead] = useState<Resource<RegistrationFunding | null>>()
  useEffect(() => {
    if (!token || !sipa) return
    const r = fundingTransferRead(() => readFunding(token, sipa))
    setRead(r)
    return () => r.close()
  }, [token, sipa])
  return useResource(read)
}
