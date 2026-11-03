import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import type { Address, Hex, PrivateKeyAccount } from "viem"
import { deriveSwapEscrowRecoverySalt, type FieldLike } from "../../../oxide/oxideAccountKeys"
import { deriveCashOutAccount } from "./cashOutKeys"
import type { CashOutDeployment } from "./cashOutDeployment"
import { buildCashOutRoute, type CashOutRoute } from "./cashOutRoute"

export interface CashOutPlanInput {
  deployment: CashOutDeployment
  masterSecret: FieldLike
  /** The next unused derivation index. */
  index: number
  /** The user's Oxide account: it alone may recover a route that cannot run. */
  recoveryAccount: Address
  /** DAI the burn takes, and the parts of it paid before the route: the prover tip and the relayer tip. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  /** 32 random bytes: the recovery salt and the LI.FI order both key off it. */
  nonce: Hex
}

export interface CashOutPlan extends CashOutRoute {
  account: PrivateKeyAccount
}

/** The Base account and the withdrawal route of one cash-out. */
export function planCashOut(input: CashOutPlanInput): CashOutPlan {
  const account = deriveCashOutAccount(input.masterSecret, input.index)
  const salt = deriveSwapEscrowRecoverySalt(input.masterSecret, input.nonce)
  const route = buildCashOutRoute({
    deployment: input.deployment,
    arriving: input.amount - input.proverTip,
    relayerTip: input.relayerTip,
    recipient: account.address,
    recoveryCommitment: deriveRecoveryCommitment(
      salt,
      EthAddress.fromString(input.recoveryAccount),
    ).toString() as Hex,
    lifiNonce: BigInt(input.nonce),
  })
  return { account, ...route }
}
