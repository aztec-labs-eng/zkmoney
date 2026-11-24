/**
 * Who funded a registration address, with which token and how much: the accepted tokens' Transfer
 * logs, read per address while a view subscribes.
 */
import type { Address } from "viem"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { readFundingTransfers, type SipaFundingTransfer } from "@obsidion/sdk"
import { inRowUnits, type SipaFundingToken } from "../../oxide/sipaFunding"
import { sipaFundingTokens, type DepositTokenFacts } from "../deposits/depositTokens"
import { selectSipaDeposit, type SipaDeposits } from "../deposits/sipaDeposits"
import type { QueryFactory, QueryState } from "../runtime/query"
import { liveStore } from "../store/liveStore"
import type { ReadonlyStore } from "../store/store"
import type { RegistrationChain, RegistrationConfig } from "./registrationFacts"
import type { PendingRegistrationRecord } from "./registrationRecord"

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

/** A failed read retries 24 s later, doubling to 5 minutes, until it lands. */
const FUNDING_BACKOFF = { baseMs: 24_000, maxMs: 300_000 }

/** One address's funding read, in one token. */
export type FundingRead = (token: Address, sipa: Address) => Promise<RegistrationFunding | null>

/** What a funding read takes from the page: the accepted tokens, the network and the L1 client. */
export interface FundingPage extends DepositTokenFacts {
  config: DepositTokenFacts["config"] & Pick<RegistrationConfig, "network">
  chain: DepositTokenFacts["chain"] & Pick<RegistrationChain, "l1Client">
}

/** Reads the address's funding from every accepted token's Transfer logs. */
export const chainFunding =
  (page: () => FundingPage): FundingRead =>
  async (token, sipa) => {
    const facts = page()
    const client = facts.chain.l1Client()
    const tokens = await sipaFundingTokens(
      facts,
      {
        address: token,
        symbol: WALLET_TOKEN_SYMBOL,
        decimals: tokenDecimalsForNetwork(facts.config.network),
      },
      "registration",
    )
    const perToken = await Promise.all(
      tokens.map((t) => readFundingTransfers(client, t.address, sipa)),
    )
    return registrationFunding(tokens, perToken)
  }

type FundingState = QueryState<RegistrationFunding | null>

/**
 * The session's funding reads, one per registration address, read while subscribed and retried on
 * `FUNDING_BACKOFF`. A rise in the address's held amount reads again: a top-up adds to the total.
 */
export function fundingTransfers(
  query: QueryFactory,
  read: FundingRead,
  deposits: Pick<SipaDeposits, "view">,
) {
  const reads = query<[sipa: string, token: string], RegistrationFunding | null>(
    "fundingTransfer",
    { load: (sipa, token) => read(token as Address, sipa as Address), retry: FUNDING_BACKOFF },
  )
  const views = new Map<string, ReadonlyStore<FundingState>>()
  const heldAt = (sipa: string) =>
    BigInt(selectSipaDeposit(deposits.view.get(), sipa)?.heldBalance ?? 0)
  return {
    of(record: Pick<PendingRegistrationRecord, "depositToken" | "sipaAddress">) {
      const sipa = record.sipaAddress.toLowerCase()
      let view = views.get(sipa)
      if (view) return view
      const entry = reads(sipa, record.depositToken)
      let held = heldAt(sipa)
      /** Reads again when the amount held rose since the last look. */
      const rose = () => {
        const now = heldAt(sipa)
        if (now > held) entry.refresh()
        held = now
      }
      view = liveStore<FundingState>(entry.get(), {
        whileSubscribed(set) {
          const offEntry = entry.subscribe(() => set(entry.get()))
          set(entry.get())
          rose()
          const offDeposits = deposits.view.subscribe(rose)
          return () => (offEntry(), offDeposits())
        },
      })
      views.set(sipa, view)
      return view
    },
  }
}
