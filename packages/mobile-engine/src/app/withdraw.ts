// What a withdrawal to an address costs, before the person confirms it, and where it can land.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  routeFee,
  withdrawalExecutor,
  type ExecutorReads,
  type Loaded,
  type PageChainCore,
  type ReadonlyStore,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { withdrawalsTo } from "@obsidion/wallet-features/withdraw/addressFacts"
import {
  bridgeOutDecimals,
  type BridgeOutAsk,
  type bridgeOutQueries,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { bridgeFee } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { isAddress, parseUnits } from "viem"
import type { WithdrawNetwork, WithdrawQuote, WithdrawTo } from "../protocol"

/** The page's routes and quotes of Across, which list no chain where the profile names none. */
export type BridgeQueries = Pick<
  ReturnType<typeof bridgeOutQueries>,
  "bridgeOutQuote" | "bridgeOutRoutes"
>

export interface WithdrawQuoteDeps {
  chain: ExecutorReads & Pick<PageChainCore, "oxideTuple">
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  bridge: BridgeQueries
}

export type RouteDeps = Pick<WithdrawQuoteDeps, "chain" | "bridge">

/** Each chain beside Ethereum the active deployment lands on, with its coin: USDC, else USDT. */
async function bridgeRoutes({ chain, bridge }: RouteDeps) {
  const { l2Token } = await chain.oxideTuple.read()
  if (!l2Token) return []
  return (await bridge.bridgeOutRoutes(l2Token).read()).flatMap((route) => {
    const coin = route.tokens.find((t) => t.symbol === "USDC") ?? route.tokens[0]
    return coin ? [{ route, token: coin.symbol }] : []
  })
}

export async function withdrawNetworks(deps: RouteDeps): Promise<WithdrawNetwork[]> {
  return (await bridgeRoutes(deps)).map(({ route, token }) => ({
    chainId: route.chain.chainId,
    name: route.chain.name,
    symbol: token,
  }))
}

/** The ask that bridges `amount` to `chainId`; a chain the deployment does not reach refuses. */
export async function bridgeAsk(deps: RouteDeps, chainId: number, amount: bigint) {
  const found = (await bridgeRoutes(deps)).find((r) => r.route.chain.chainId === chainId)
  if (!found) throw new WalletError("invariant", `No withdrawal lands on chain ${chainId}`)
  const { route, token } = found
  const ask: BridgeOutAsk = {
    provider: route.provider,
    l2Token: route.l2Token,
    chainId,
    token,
    amount,
    proverTip: 0n,
  }
  return { chain: route.chain, token, ask }
}

/**
 * The fee `submitSponsoredWithdrawal` takes with no prover tip, as the web's direct route quotes it.
 * To another chain, the Across quote for `amount`; none until the amount is typed.
 */
export async function quoteWithdrawal(
  deps: WithdrawQuoteDeps,
  { address, chainId, amount }: WithdrawTo & { amount?: string },
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), deps.withdrawals.get().records) === 0
  const { chain } = deps
  if (chainId === undefined) {
    const executor = await withdrawalExecutor(chain, await chain.oxideTuple.read(), "stablecoin")
    return { valid: true, fee: routeFee(0n, executor).floorAtomic.toString(), firstTime }
  }
  const atomic = amount ? parseUnits(amount, DEFAULT_DECIMALS) : 0n
  const { token, ask } = await bridgeAsk(deps, chainId, atomic)
  if (!amount) return { valid: true, firstTime }
  const answer = await deps.bridge.bridgeOutQuote(ask).read()
  if (!answer.quote) return { valid: true, firstTime, minimum: answer.floor.toString() }
  const decimals = bridgeOutDecimals(token, chainId)
  return {
    valid: true,
    firstTime,
    fee: bridgeFee(atomic, answer.quote, decimals).toString(),
    lands: { atomic: answer.quote.minReceived.toString(), decimals, symbol: token },
  }
}
