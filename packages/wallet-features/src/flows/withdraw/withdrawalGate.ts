/** What a withdrawal from Main is checked against before anything is signed or recorded. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { ChainFacts } from "@obsidion/front-core/headless"
import {
  assertWithinNetworkMax,
  assertWithinWithdrawalLimit,
  withdrawalLimitProblem,
} from "../../limits/withdrawalLimit"

/**
 * Reads the most a verified account's withdrawal may debit now, base units of Main's token.
 * Undefined where the published limit applies. `direct` is DAI on Ethereum with no gas share.
 */
export type ReadVerifiedCeiling = (direct: boolean) => Promise<bigint | undefined>

/** What the gate reads. Without `verifiedCeiling` the published limit applies. */
interface WithdrawalGateDeps {
  session: { page: { chain: Pick<ChainFacts, "currentTxAmountCap"> } }
  verifiedCeiling?: ReadVerifiedCeiling
}

/**
 * Refuses a withdrawal over the account's limit: its tier's while it is verified and the withdrawal
 * is `direct`, and the published one otherwise. Whatever the limit, it may not pass the network's
 * maximum.
 */
export async function assertWithdrawalAllowed(
  { session, verifiedCeiling }: WithdrawalGateDeps,
  debitAtomic: bigint,
  direct: boolean,
): Promise<void> {
  const cap = await session.page.chain.currentTxAmountCap.read()
  // Read only for a debit the published limit refuses, so no other withdrawal waits on it.
  const over = withdrawalLimitProblem(debitAtomic, cap)
  const ceiling = over && (await verifiedCeiling?.(direct))
  assertWithinWithdrawalLimit(debitAtomic, cap, "withdrawal", DEFAULT_DECIMALS, ceiling)
  assertWithinNetworkMax(debitAtomic, cap)
}
