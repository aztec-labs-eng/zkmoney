import { EthAddress, type AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { WithdrawalOptions } from "@obsidion/sdk"
import { buildStakeOnWithdraw } from "@oxide/experiments/stake/withdraw_escrow.js"
import { getAddress, type Address, type Hex } from "viem"
import { deriveStakeEscrowRecoverySalt, type FieldLike } from "../../../oxide/oxideAccountKeys"
import type { WithdrawalRecord } from "../bridge/types"
import { tupleField } from "../savings/savingsMoveQuote"
import type { StakeQuote } from "./types"

/** The Broadcaster bindings the escrow builder takes; the sdk registers one for an address. */
export type StakeBroadcaster = Parameters<typeof buildStakeOnWithdraw>[0]["broadcaster"]

export interface StakeMoveBuildDeps {
  broadcaster: StakeBroadcaster
  tuple: OxideEnvTuple
  masterSecret: FieldLike
  /** The L2 account that burns the DAI. */
  from: AztecAddress
  /** The staking account the vault mints shares to. */
  receiver: Address
  /** The L1 account whose signature recovers the escrow: this wallet's OxideAccount. */
  recoveryAccount: Address
}

export interface StakeMoveBuild {
  escrow: Address
  /** What the burn's sdk options carry, so the burn tx broadcasts the escrow's run. */
  escrowOptions: NonNullable<WithdrawalOptions["escrow"]>
  /** What the burn's record keeps, so the tracker runs the escrow leg and a rescan rebuilds it. */
  stakeMove: NonNullable<WithdrawalRecord["stakeMove"]>
}

/**
 * The burn into a counterfactual stake escrow for a quoted stake. The recovery salt comes from the master secret and a
 * fresh nonce, so a wallet restored from its secret can still recover the DAI of a stake that never ran.
 */
export function buildStakeMove(deps: StakeMoveBuildDeps, quote: StakeQuote): StakeMoveBuild {
  const factory = tupleField(deps.tuple, "stakeEscrowFactory")
  const nonce = Fr.random().toString() as Hex
  const built = buildStakeOnWithdraw({
    broadcaster: deps.broadcaster,
    stakeEscrowFactory: EthAddress.fromString(factory),
    dai: EthAddress.fromString(tupleField(deps.tuple, "token")),
    from: deps.from,
    plainWithdrawalExecutor: EthAddress.fromString(
      tupleField(deps.tuple, "plainWithdrawalExecutor"),
    ),
    amount: quote.amount,
    withdrawalRelayerTip: quote.releaseTip,
    proverTip: 0n,
    fpcFundingCut: quote.sourceCut,
    receiver: EthAddress.fromString(deps.receiver),
    minShares: quote.minShares,
    recoveryAccount: EthAddress.fromString(deps.recoveryAccount),
    relayerTip: quote.escrowTip,
    nonce,
    recoverySalt: deriveStakeEscrowRecoverySalt(deps.masterSecret, nonce),
  })
  if (built.operation.kind !== "withdraw") throw new Error("The stake escrow built no withdrawal")
  const escrow = getAddress(built.escrow.toString())
  const meta = {
    factory,
    receiver: deps.receiver,
    minShares: quote.minShares,
    recoveryCommitment: built.escrowArgs.recoveryCommitment,
    relayerTip: quote.escrowTip,
    nonce,
  }
  return {
    escrow,
    escrowOptions: {
      escrow: built.escrow,
      userPayload: built.operation.userPayload,
      l1Operation: built.l1Operation,
      stake: meta,
    },
    stakeMove: {
      ...meta,
      escrow,
      minShares: quote.minShares.toString(),
      relayerTip: quote.escrowTip.toString(),
      quotedShares: quote.shares.toString(),
      quotedAssets: quote.assets.toString(),
    },
  }
}
