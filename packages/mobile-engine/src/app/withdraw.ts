// What a withdrawal to an address costs and delivers, before the person confirms it.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  isEtherfiCash,
  isEtherfiContact,
  routeFee,
  simulateSwapForTuple,
  withdrawalExecutor,
  within,
  type Contacts,
  type EtherfiAddressVerdict,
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

/** How long a quote waits on ether.fi's answer, as the web's withdraw sheet waits. */
export const ETHERFI_READ_WAIT_MS = 5_000

export interface EtherfiReads {
  /** The account's contact book, whose ether.fi rows the web saved or the person named. */
  book: Pick<Contacts, "all">
  /** ether.fi's own answer for `address`. */
  verdict(address: Address): Promise<EtherfiAddressVerdict>
}

/** Whether the book saves `address` as an ether.fi Cash address. A book that fails to read saves none. */
export async function savedEtherfi(book: EtherfiReads["book"], address: Address) {
  const entries = await bestEffort("unknown", book.all())
  const at = address.toLowerCase()
  return !!entries?.some((e) => isEtherfiContact(e) && e.address.toLowerCase() === at)
}

/**
 * Whether `address` is an ether.fi Cash account: saved as one, as the web reads a saved contact,
 * else by ether.fi's answer. An answer that fails or takes over {@link ETHERFI_READ_WAIT_MS} says it
 * is not, as on the web.
 */
export async function isEtherfiAddress(reads: EtherfiReads, address: Address) {
  if (await savedEtherfi(reads.book, address)) return true
  const verdict = await bestEffort(
    "unknown",
    within(reads.verdict(address), "ether.fi check", { ms: ETHERFI_READ_WAIT_MS }),
  )
  return !!verdict && isEtherfiCash(verdict.kind)
}

/**
 * The coins a withdrawal can arrive as: the web's withdrawal choices less ETH, which the page sends
 * no swap escrow for, and to an ether.fi Cash address only the ones ether.fi credits.
 */
export function withdrawCoins(
  tuple: Parameters<typeof withdrawalReceiveAssets>[0],
  etherfi: boolean,
): WithdrawCoin[] {
  const offered = withdrawalReceiveAssets(tuple).flatMap((o) => (o.id === "ETH" ? [] : [o.id]))
  return etherfi ? offered.filter((coin) => ETHERFI_RECEIVE_ASSETS.includes(coin)) : offered
}

export interface WithdrawQuoteDeps {
  chain: WithdrawChain
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  etherfi: EtherfiReads
}

/**
 * The fee `submitSponsoredWithdrawal` takes with no prover tip, as the web's direct route quotes it,
 * and the coins the address can receive.
 */
export async function quoteWithdrawal(
  { chain, withdrawals, etherfi }: WithdrawQuoteDeps,
  { address }: WithdrawTo,
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), withdrawals.get().records) === 0
  const tuple = await chain.oxideTuple.read()
  const [executor, cash] = await Promise.all([
    withdrawalExecutor(chain, tuple, "stablecoin"),
    isEtherfiAddress(etherfi, getAddress(address)),
  ])
  const fee = routeFee(0n, executor).floorAtomic.toString()
  const coins = withdrawCoins(tuple, cash)
  return { valid: true, fee, firstTime, coins, ...(cash && { etherfi: true as const }) }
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

/** Reads what a withdrawal pays out in a coin now: `arrivalCommit` over the page's reads. */
export type ArrivalRead = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
) => Promise<SwapCommit | undefined>

/** What a withdrawal reads while the person prices it and once they confirm it. */
export interface PayoutReads {
  arrival: ArrivalRead
  /** The coins `recipient` can receive, judged by the book alone: the quote already asked ether.fi. */
  coins(recipient: Address): Promise<readonly WithdrawCoin[]>
}

/** An {@link ArrivalRead} as the pay sheet shows it. */
export async function quoteWithdrawalArrival(
  arrival: ArrivalRead,
  { address, coin }: WithdrawTo & { coin: WithdrawCoin },
  amountAtomic: bigint,
): Promise<WithdrawArrival> {
  if (!isAddress(address)) throw new WalletError("invariant", "the address fails its checksum")
  const commit = await arrival(getAddress(address), amountAtomic, coin)
  return commit ? { atomic: commit.amountOut.toString(), decimals: commit.decimals } : null
}

/**
 * The swap a withdrawal arriving as `coin` commits to: none for DAI, else the price read as its
 * burn is built, as the web's confirm commits to its last quote. Refuses before any burn a coin the
 * address is not offered, and a swap the fee leaves nothing of.
 */
export async function withdrawalSwap(
  reads: PayoutReads,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
): Promise<SwapCommit | undefined> {
  if (!(await reads.coins(recipient)).includes(coin))
    throw new WalletError("invariant", `the address is not offered ${coin}`)
  if (coin === "DAI") return undefined
  const swap = await reads.arrival(recipient, amountAtomic, coin)
  if (!swap) throw new WalletError("withdraw.swapFeeUnavailable", coin)
  return swap
}
