import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"

import type {
  Operation as TokenOperationCall,
  WithdrawOperation,
} from "@oxide/oxide-client/l2_operations.js"
import type { BenchmarkFlow } from "@obsidion/core/types"

export interface L2SubmitContext {
  wallet: Wallet
  node: AztecNode
  paymentMethod?: FeePaymentMethod
  operationId?: string
  benchmarkFlow?: BenchmarkFlow
}

export type Operation =
  | TokenOperationCall
  | {
      kind: "outerCall"
      interaction: ContractFunctionInteraction
      authwits?: AuthWitness[]
      additionalScopes?: AztecAddress[]
      withdrawals?: WithdrawOperation[]
    }
