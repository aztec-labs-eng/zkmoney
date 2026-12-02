// What a withdrawal to an address costs, before the person confirms it.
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
import { isAddress } from "viem"
import type { WithdrawQuote, WithdrawTo } from "../protocol"

export interface WithdrawQuoteDeps {
  chain: ExecutorReads & Pick<PageChainCore, "oxideTuple">
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
}

/** The fee `submitSponsoredWithdrawal` takes with no prover tip, as the web's direct route quotes it. */
export async function quoteWithdrawal(
  { chain, withdrawals }: WithdrawQuoteDeps,
  { address }: WithdrawTo,
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), withdrawals.get().records) === 0
  const executor = await withdrawalExecutor(chain, await chain.oxideTuple.read(), "stablecoin")
  return { valid: true, fee: routeFee(0n, executor).floorAtomic.toString(), firstTime }
}
