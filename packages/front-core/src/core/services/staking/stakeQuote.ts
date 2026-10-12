import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  StakeTipExceedsFundingError,
  minStakeShares,
  quoteSkyReleaseTip,
  quoteStake,
  readFpcFundingCut,
} from "@obsidion/sdk"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import type { Address, PublicClient } from "viem"
import { tupleField } from "../savings/savingsMoveQuote"
import type { StakeQuote } from "./types"

/** Slippage between the quote and the escrow's run, which waits for the burn to be proven. */
export const STAKE_SLIPPAGE_BPS = 150n

/** The amount cannot pay the stake's fees; `fee` is what they come to, in DAI. */
export class StakeFeeError extends Error {
  constructor(readonly fee: bigint) {
    super("The amount does not cover the stake's fees")
  }
}

/** The tuple carries the staking stack: without it the wallet offers no staking. */
export function hasStakingStack(tuple: OxideEnvTuple): boolean {
  return Boolean(
    tuple.stakeEscrowFactory &&
      tuple.stakeVault &&
      tuple.operationExecutor &&
      tuple.withdrawalSubsidy &&
      tuple.plainWithdrawalExecutor &&
      tuple.l2Broadcaster &&
      tuple.accountFactory,
  )
}

export interface StakeQuoteDeps {
  client: PublicClient
  tuple: OxideEnvTuple
  /** The staking account the shares are minted to. */
  receiver: Address
  /** The portal's `FPC_FUNDING_CUT`; fronts cache it. */
  cutOf?: (portal: Address) => Promise<bigint>
}

/**
 * Prices a stake the way the escrow settles it: the portal's cut and the release tip come off the burn, the escrow's
 * run pays its tip, and the rest is swapped and deposited.
 */
export async function quoteStakeMove(deps: StakeQuoteDeps, amount: bigint): Promise<StakeQuote> {
  const { client, tuple } = deps
  const portal = tupleField(tuple, "portal")
  const withdrawalSubsidy = tupleField(tuple, "withdrawalSubsidy")
  const cutOf = deps.cutOf ?? ((address: Address) => readFpcFundingCut(client, address))
  const [sourceCut, release] = await Promise.all([
    cutOf(portal),
    // A stake's release is a plain DAI release, the same one a Sky move in pays.
    quoteSkyReleaseTip(client, withdrawalSubsidy, SkyRoute.Stake),
  ])
  const releaseTip = release.relayerTip
  const escrowFunding = amount - sourceCut - releaseTip
  const feeBefore = sourceCut + releaseTip
  if (escrowFunding <= 0n) throw new StakeFeeError(feeBefore)
  const quote = await quoteStake(
    client,
    {
      stakeEscrowFactory: tupleField(tuple, "stakeEscrowFactory"),
      stakeVault: tupleField(tuple, "stakeVault"),
      operationExecutor: tupleField(tuple, "operationExecutor"),
      dai: tupleField(tuple, "token"),
      withdrawalSubsidy,
    },
    { escrowFunding, receiver: deps.receiver, sender: tupleField(tuple, "operationExecutor") },
  ).catch((err: unknown) => {
    if (err instanceof StakeTipExceedsFundingError)
      throw new StakeFeeError(feeBefore + err.tip.relayerTip)
    throw err
  })
  if (quote.shares <= 0n) throw new StakeFeeError(feeBefore + quote.relayerTip)
  return {
    amount,
    sourceCut,
    releaseTip,
    escrowFunding,
    escrowTip: quote.relayerTip,
    shares: quote.shares,
    minShares: minStakeShares(quote.shares, STAKE_SLIPPAGE_BPS),
    assets: quote.assets,
    fee: feeBefore + quote.relayerTip,
  }
}
