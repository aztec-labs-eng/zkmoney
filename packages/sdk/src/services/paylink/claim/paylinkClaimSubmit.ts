import type {
  BatchCall,
  ContractFunctionInteraction,
  SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Capsule } from "@aztec-labs/stdlib/tx"

import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import type { MethodOptions } from "../../ServiceBase.js"
import { type BuildTeeOperationSendOpts, buildTeeOperation } from "../../tee/teeOperation.js"
import type { Operation } from "../../../oxide/index.js"
import type { PlainWithdrawalContext, WithdrawOperation } from "../../../oxide/withdrawal/plainWithdrawal.js"
import type { ClaimSubmitContext } from "../types.js"
import { makePaylinkSpendMetadataResolver } from "./paylinkSpendMetadata.js"
import { resolveFeePaymentMethod } from "../../helpers/feeResolution.js"

export function buildOperationCall(
  op: Operation,
  capsules: Capsule[],
): ContractFunctionInteraction {
  if (op.kind !== "outerCall") {
    throw new Error(
      `[paylinkClaimSubmit.buildOperationCall] Unexpected operation kind "${op.kind}"; this builder only handles outerCall.`,
    )
  }
  return op.interaction.with({
    capsules,
    authWitnesses: op.authwits ?? [],
  })
}

export interface PreparedPaylinkClaimSubmit {
  initFn: () => Promise<{
    interaction: BatchCall
    sendOpts: BuildTeeOperationSendOpts
  }>
  buildResult: (data: { txHash: string; receipt: TxReceipt }) => {
    txHash: string
    receipt: TxReceipt
  }
  sendOptions: SendInteractionOptions
}

export async function preparePaylinkClaimSubmit(args: {
  wallet: ObsidionWallet
  node: AztecNode
  interaction: ContractFunctionInteraction
  batchSender: AztecAddress
  submitContext: ClaimSubmitContext
  withdrawal?: { declared: WithdrawOperation; plainWithdrawal: PlainWithdrawalContext }
  options?: MethodOptions
}): Promise<PreparedPaylinkClaimSubmit> {
  const { wallet, node, interaction, batchSender, submitContext, options } = args

  const feePaymentMethod = await resolveFeePaymentMethod(
    options,
    submitContext.feePaymentMethod,
    wallet,
    batchSender,
  )

  const resolveSpendMetadata = makePaylinkSpendMetadataResolver(
    submitContext.paylinkInstance,
    submitContext.depositTxHash,
    submitContext.paylinkKeys,
  )

  const tokenContract = await submitContext.tokenService.getTokenContract()
  const teeSigner = submitContext.teeSigner

  const initFn = async () => {
    const { batchCall, sendOpts } = await buildTeeOperation(
      {
        wallet,
        node,
        paymentMethod: feePaymentMethod,
        operationId: options?.operationId,
        benchmarkFlow: options?.kind,
      },
      batchSender,
      {
        tokenContract,
        signer: teeSigner,
        plainWithdrawal: args.withdrawal?.plainWithdrawal,
        operations: [
          {
            kind: "outerCall",
            interaction,
            additionalScopes: [submitContext.paylinkInstance.address],
            withdrawals: args.withdrawal ? [args.withdrawal.declared] : undefined,
          },
        ],
        buildOperationCall,
        resolveSpendMetadata,
      },
    )
    return { interaction: batchCall, sendOpts }
  }

  const buildResult = ({ txHash, receipt }: { txHash: string; receipt: TxReceipt }) => ({
    txHash,
    receipt,
  })

  const baselineSendOptions =
    options?.sendOptions ?? (await wallet.getDefaultSendOptions(batchSender))
  const sendOptions: SendInteractionOptions = {
    ...baselineSendOptions,
    from: batchSender,
    additionalScopes: [
      ...(baselineSendOptions?.additionalScopes ?? []),
      submitContext.paylinkInstance.address,
    ],
  }

  return { initFn, buildResult, sendOptions }
}
