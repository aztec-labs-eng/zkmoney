import type {
  BatchCall,
  Contract,
  ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import type { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"

import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import type { MethodOptions } from "../../ServiceBase.js"
import {
  type BuildTeeOperationSendOpts,
  buildTeeOperation,
  requireSpendMetadataResolver,
} from "../../tee/teeOperation.js"
import { resolveFeePaymentMethod } from "../../helpers/feeResolution.js"
import type { DepositSpendMetadataResolver, SpendMetadataResolver } from "../../../oxide/index.js"
import { buildOperationCall as paylinkOuterCallBuilder } from "../claim/paylinkClaimSubmit.js"

export interface PreparedDepositSubmit {
  batchCall: BatchCall
  sendOpts: BuildTeeOperationSendOpts
}

export async function prepareDepositSubmit(args: {
  wallet: ObsidionWallet
  node: AztecNode
  sender: AztecAddress
  teeSigner: RegisteredTeeSigner
  tokenContract: Contract
  depositInteraction: ContractFunctionInteraction
  paylinkInstance: ContractInstanceWithAddress
  authwit: AuthWitness
  teeUnsignedInteractions?: ContractFunctionInteraction[]
  options?: MethodOptions<{
    resolveSpendMetadata?: SpendMetadataResolver
    resolveDepositSpendMetadata?: DepositSpendMetadataResolver
  }>
}): Promise<PreparedDepositSubmit> {
  const {
    wallet,
    node,
    sender,
    teeSigner,
    tokenContract,
    depositInteraction,
    paylinkInstance,
    authwit,
    options,
  } = args

  const feePaymentMethod = await resolveFeePaymentMethod(options, undefined, wallet, sender)
  const resolveSpendMetadata = requireSpendMetadataResolver(
    options ?? {},
    "PaylinkService.createPaylinkContract",
  )

  const { batchCall, sendOpts } = await buildTeeOperation(
    {
      wallet,
      node,
      paymentMethod: feePaymentMethod,
      operationId: options?.operationId,
      benchmarkFlow: options?.kind,
    },
    sender,
    {
      tokenContract,
      signer: teeSigner,
      operations: [
        {
          kind: "outerCall",
          interaction: depositInteraction,
          authwits: [authwit],
          additionalScopes: [paylinkInstance.address],
        },
      ],
      buildOperationCall: paylinkOuterCallBuilder,
      teeUnsignedInteractions: args.teeUnsignedInteractions,
      resolveSpendMetadata,
      resolveDepositSpendMetadata: options?.resolveDepositSpendMetadata,
    },
  )

  return { batchCall, sendOpts }
}
