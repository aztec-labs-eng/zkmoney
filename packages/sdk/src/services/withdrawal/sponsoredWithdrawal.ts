// A direct DAI withdrawal as the messages it was planned in: how many one sponsored transaction carries, the terms they
// settle on, and the one token call that burns them all.
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MAX_L1_OPERATIONS_PER_BATCH } from "@obsidion/app-client/broadcaster_calls.js"
import { buildFinalizationRequestBatchCall } from "@obsidion/app-client/withdrawal_finalization_request.js"
import type { ContractService } from "@obsidion/contracts"
import {
  type WithdrawBatchOperation,
  getMaxBatchWithdrawals,
} from "@oxide/oxide-client/l2_operations.js"
import {
  type ClaimFpcPolicy,
  claimFpcPolicySponsorsAnyCall,
} from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  PlainWithdrawalContext,
  WithdrawOperation,
} from "../../oxide/withdrawal/plainWithdrawal.js"
import {
  type WithdrawalOptions,
  type WithdrawalSettlement,
  directWithdrawal,
  isSwappedPayout,
  readStablecoinSettlement,
  sourceDeployment,
  stablecoinPayout,
} from "./plainWithdrawal.js"

/** One L2-to-L1 message of a planned withdrawal. */
export interface WithdrawalMessage {
  /** What the message takes from the balance, its fees and tips included. */
  amount: bigint
  /** Paid to the first prover of the burn's checkpoint, out of `amount`. */
  proverTip: bigint
}

/** A withdrawal has more messages than one sponsored transaction carries, or none. */
export class WithdrawalCapacityError extends Error {
  constructor(readonly messages: number, readonly capacity: number) {
    super(
      `one sponsored transaction carries 1 to ${capacity} messages of a withdrawal, not ${messages}`,
    )
    this.name = "WithdrawalCapacityError"
  }
}

/** A withdrawal that pays anything but DAI to its recipient cannot be sent as planned messages. */
export class WithdrawalPayoutError extends Error {
  constructor() {
    super(
      "a withdrawal sent as planned messages pays its recipient DAI, " +
        "with no swap, gas share, escrow or vault move",
    )
    this.name = "WithdrawalPayoutError"
  }
}

/**
 * How many messages one sponsored withdrawal carries. Only a policy that sponsors any call takes the calls that hold
 * several, and a token from before `withdraw_batch` has none.
 */
export function sponsoredWithdrawalCapacity(
  policy: ClaimFpcPolicy,
  tokenArtifact: ContractArtifact,
): number {
  const batches = tokenArtifact.functions.some(({ name }) => name === "withdraw_batch")
  if (!batches || !claimFpcPolicySponsorsAnyCall(policy)) return 1
  return Math.min(getMaxBatchWithdrawals(tokenArtifact), MAX_L1_OPERATIONS_PER_BATCH)
}

/** The terms a direct DAI withdrawal of `token` settles on. Any other payout is refused. */
export async function readWithdrawalSettlement(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  options: WithdrawalOptions,
): Promise<WithdrawalSettlement> {
  const { stablecoin, swap, escrow, multiStep } = options
  if (!stablecoin || isSwappedPayout(stablecoin) || swap || escrow || multiStep) {
    throw new WithdrawalPayoutError()
  }
  const tuple = await sourceDeployment(service, token, options)
  return readStablecoinSettlement(wallet, service, tuple, options.l1)
}

/** The one token call that burns every message: `withdraw` for one, `withdraw_batch` for several. */
export function planSettledWithdrawal(
  settlement: WithdrawalSettlement,
  burn: {
    from: AztecAddress
    recipient: EthAddress
    messages: readonly WithdrawalMessage[]
    authwitNonce: Fr
  },
): {
  operation: WithdrawOperation | WithdrawBatchOperation
  plainWithdrawal: PlainWithdrawalContext
} {
  const { from, recipient, messages, authwitNonce } = burn
  const [first, ...others] = messages.map(({ amount, proverTip }) => {
    const message = { from, recipient, amount, proverTip, authwitNonce }
    return directWithdrawal(message, stablecoinPayout(settlement, message, { route: "DAI" }))
  })
  if (!first) throw new Error("A withdrawal has at least one message")
  const { operation, plainWithdrawal } = first
  if (others.length === 0) return { operation, plainWithdrawal }
  return {
    operation: {
      kind: "withdrawBatch",
      from,
      executor: operation.executor,
      userPayload: operation.userPayload,
      authwitNonce,
      withdrawals: [first, ...others].map(({ operation: { amount, proverTip, recoveryMemo } }) => ({
        amount,
        proverTip,
        recoveryMemo,
      })),
      buildFinalizationRequestCalls: (finalizationData) => [
        buildFinalizationRequestBatchCall(settlement.finalizationRequest, finalizationData),
      ],
    },
    plainWithdrawal,
  }
}
