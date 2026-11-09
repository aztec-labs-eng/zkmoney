import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { buildSkyEscrowMove } from "@obsidion/sdk"
import type { SkyEscrowMoveArgs, WithdrawalOptions } from "@obsidion/sdk"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import type { Address, Hex } from "viem"
import { deriveSkyEscrowSalts, type FieldLike } from "../../../oxide/oxideAccountKeys"
import type { WithdrawalRecord } from "../bridge/types"
import {
  savingsSourceExecutor,
  tupleField,
  type SavingsDeployments,
  type SkyFactory,
} from "./savingsDeployment"
import { savingsRoute } from "./savingsMoveQuote"
import type { SavingsQuote } from "./types"

/** Main's Broadcaster binding, which the sdk registers for an address. */
export type SkyBroadcaster = SkyEscrowMoveArgs["broadcaster"]

export interface SavingsMoveBuildDeps {
  broadcaster: SkyBroadcaster
  deployments: SavingsDeployments
  factory: SkyFactory
  masterSecret: FieldLike
  /** The account that claims the destination deposit. */
  recipient: AztecAddress
  /** The L1 account whose signature recovers the escrow: this wallet's OxideAccount. */
  recoveryAccount: Address
}

export interface SavingsMoveBuild {
  escrow: Address
  nonce: Hex
  recipientCommitment: Hex
  /** What the burn's sdk options carry, so the burn tx broadcasts the escrow's run. */
  escrowOptions: NonNullable<WithdrawalOptions["escrow"]>
  /** What the burn's record keeps, so a rescan rebuilds the move. */
  skyMove: NonNullable<WithdrawalRecord["skyMove"]>
}

/**
 * The burn into a counterfactual Sky escrow for a quoted move. The salts come from the master secret
 * and a fresh nonce, so a wallet restored from its secret can still claim or recover the move.
 */
export async function buildSavingsMove(
  deps: SavingsMoveBuildDeps,
  quote: SavingsQuote,
): Promise<SavingsMoveBuild> {
  const { main, savings } = deps.deployments
  const source = quote.direction === "in" ? main : savings
  const executor = savingsSourceExecutor(deps.deployments, quote.direction)
  const nonce = Fr.random().toString() as Hex
  const salts = deriveSkyEscrowSalts(deps.masterSecret, nonce)
  const recipientCommitment = (
    await computeRecipientCommitment(salts.recipient, deps.recipient)
  ).toString() as Hex
  const move = buildSkyEscrowMove({
    broadcaster: deps.broadcaster,
    factory: deps.factory.address,
    dai: deps.factory.dai,
    from: deps.recipient,
    portal: tupleField(source, "portal"),
    executor: { address: executor, fee: quote.withdrawalFee },
    amount: quote.amount,
    route: savingsRoute(quote.direction),
    recipientCommitment,
    recovery: { salt: salts.recovery, account: deps.recoveryAccount },
    nonce,
    escrowTip: quote.escrowTip,
    releaseTip: quote.releaseTip,
  })
  return {
    escrow: move.escrow,
    nonce,
    recipientCommitment,
    escrowOptions: move.options,
    skyMove: {
      direction: quote.direction,
      factory: deps.factory.address,
      recipientCommitment,
      recoveryCommitment: move.args.recoveryCommitment,
      relayerTip: quote.escrowTip.toString(),
      nonce,
    },
  }
}
