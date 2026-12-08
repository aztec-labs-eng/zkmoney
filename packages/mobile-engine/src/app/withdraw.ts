// What a withdrawal to an address costs and delivers, before the person confirms it.
import { WalletError } from "@obsidion/core/errors"
import {
  routeFee,
  simulateSwapForTuple,
  withdrawalExecutor,
  type ExecutorReads,
  type Loaded,
  type PageChainConfig,
  type PageChainCore,
  type ReadonlyStore,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { withdrawalsTo } from "@obsidion/wallet-features/withdraw/addressFacts"
import { ETHERFI_RECEIVE_ASSETS } from "@obsidion/wallet-features/withdraw/etherfi"
import { withdrawalReceiveAssets } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import type { SwapCommit } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { getAddress, isAddress, type Address } from "viem"
import type { WithdrawArrival, WithdrawCoin, WithdrawQuote, WithdrawTo } from "../protocol"

type WithdrawChain = ExecutorReads & Pick<PageChainCore, "oxideTuple">

export interface WithdrawQuoteDeps {
  chain: WithdrawChain
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  /** Whether `address` is an ether.fi Cash account. A read that fails says it is not, as on the web. */
  etherfi(address: Address): Promise<boolean>
}

/**
 * The fee `submitSponsoredWithdrawal` takes with no prover tip, as the web's direct route quotes it,
 * and the coins the address can receive: the web's withdrawal choices less ETH, which the page sends
 * no swap escrow for.
 */
export async function quoteWithdrawal(
  { chain, withdrawals, etherfi }: WithdrawQuoteDeps,
  { address }: WithdrawTo,
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), withdrawals.get().records) === 0
  const tuple = await chain.oxideTuple.read()
  const offered = withdrawalReceiveAssets(tuple).flatMap((o) => (o.id === "ETH" ? [] : [o.id]))
  // ether.fi matters only where USDC and USDT are offered: it credits nothing else.
  const [executor, cash] = await Promise.all([
    withdrawalExecutor(chain, tuple, "stablecoin"),
    offered.length > 1 ? etherfi(getAddress(address)) : false,
  ])
  const fee = routeFee(0n, executor).floorAtomic.toString()
  if (!cash) return { valid: true, fee, firstTime, coins: offered }
  const coins = offered.filter((coin) => ETHERFI_RECEIVE_ASSETS.includes(coin))
  return { valid: true, fee, firstTime, coins, etherfi: true }
}

export interface WithdrawArrivalDeps {
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
  chain: WithdrawChain
}

/**
 * What a withdrawal of `amountAtomic` to `recipient` pays out in `coin` now, read off the
 * stablecoin withdrawal executor as the web's route quote reads it, with no prover tip. Undefined
 * when the fee leaves nothing to swap.
 */
export async function arrivalCommit(
  { config, chain }: WithdrawArrivalDeps,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
): Promise<SwapCommit | undefined> {
  const tuple = await chain.oxideTuple.read()
  const reads = {
    config,
    chain: {
      ...chain,
      swapSimulator: () => {
        throw new WalletError("invariant", "the page sends no swap escrow")
      },
    },
  }
  const { fee, estimate } = await simulateSwapForTuple(
    { output: coin, amountAtomic, recipient },
    tuple,
    reads,
  )
  return estimate && { relayerTip: fee.swapRelayerTip, ...estimate }
}

/** {@link arrivalCommit} as the pay sheet shows it. */
export async function quoteWithdrawalArrival(
  deps: WithdrawArrivalDeps,
  { address, coin }: WithdrawTo & { coin: WithdrawCoin },
  amountAtomic: bigint,
): Promise<WithdrawArrival> {
  if (!isAddress(address)) throw new WalletError("invariant", "the address fails its checksum")
  const commit = await arrivalCommit(deps, getAddress(address), amountAtomic, coin)
  return commit ? { atomic: commit.amountOut.toString(), decimals: commit.decimals } : null
}

/** Reads what a withdrawal pays out in a coin now: `arrivalCommit` over the page's reads. */
export type ArrivalRead = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
) => Promise<SwapCommit | undefined>

/**
 * The swap a withdrawal arriving as `coin` commits to: none for DAI, else the price read as its
 * burn is built, as the web's confirm commits to its last quote. A swap the fee leaves nothing of
 * is refused before any burn.
 */
export async function withdrawalSwap(
  arrival: ArrivalRead,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
): Promise<SwapCommit | undefined> {
  if (coin === "DAI") return undefined
  const swap = await arrival(recipient, amountAtomic, coin)
  if (!swap) throw new WalletError("withdraw.swapFeeUnavailable", coin)
  return swap
}
