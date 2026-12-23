/** What a withdrawal from Main is checked against before anything is signed or recorded. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  selectVerifiedRoutes,
  type ChainFacts,
  type Page,
  type Session,
  type VerifiedPage,
} from "@obsidion/front-core/headless"
import {
  assertWithinNetworkMax,
  assertWithinWithdrawalLimit,
  withdrawalLimitProblem,
} from "../limits/withdrawalLimit"
import { selectCredential } from "../verified/credential"
import { selectWithdrawalCeiling } from "../verified/withdrawalCeiling"

/** What the gate reads: the account's credential, and the page's deployment and network maximum. */
export type WithdrawalGateSession = Pick<Session, "credential"> & {
  page: VerifiedPage &
    Pick<Page, "now"> & { chain: Pick<ChainFacts, "currentTxAmountCap" | "oxideTuple"> }
}

/** The account's verified ceiling now; undefined where the published limit applies. */
async function readCeiling(
  { credential, page }: WithdrawalGateSession,
  direct: boolean,
): Promise<bigint | undefined> {
  if (!direct || !credential) return undefined
  const { chain, config } = page
  const [held, { deployment }, { portal }] = await Promise.all([
    credential.read(),
    chain.oxideDeployment.read(),
    chain.oxideTuple.read(),
  ])
  return selectWithdrawalCeiling({
    standing: selectCredential(held, Math.floor(page.now() / 1000)),
    routes: selectVerifiedRoutes(deployment, config.features.verifiedDeposits),
    mainPortal: portal,
    direct,
  })
}

/**
 * Refuses a withdrawal over the account's limit, which is its tier's while it is verified and the
 * withdrawal is `direct`: DAI on Ethereum with no gas share. Whatever the limit, no burn of it may
 * pass the network's maximum, which it returns. `largestBurnAtomic` is the whole debit unless the
 * caller sends several burns.
 */
export async function assertWithdrawalAllowed(
  session: WithdrawalGateSession,
  debitAtomic: bigint,
  direct: boolean,
  largestBurnAtomic = debitAtomic,
): Promise<bigint> {
  const cap = await session.page.chain.currentTxAmountCap.read()
  // Read only for a debit the published limit refuses, so no other withdrawal waits on it.
  const ceiling = withdrawalLimitProblem(debitAtomic, cap) && (await readCeiling(session, direct))
  assertWithinWithdrawalLimit(debitAtomic, cap, "withdrawal", DEFAULT_DECIMALS, ceiling)
  assertWithinNetworkMax(largestBurnAtomic, cap)
  return cap
}
