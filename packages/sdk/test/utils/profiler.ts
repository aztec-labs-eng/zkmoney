import {
  ContractFunctionInteraction,
  DeployMethod,
  SimulateInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { TxExecutionRequest, TxProfileResult } from "@aztec/stdlib/tx"
import type { PXE } from "@aztec/pxe/server"

interface ExecutionStep {
  id: number
  method: string
  gateCount: number
}

export const profile = async (
  contractFunctionInteraction: ContractFunctionInteraction | DeployMethod,
  options: SimulateInteractionOptions,
) => {
  const result = await contractFunctionInteraction.profile({
    ...options,
    profileMode: "gates",
    skipProofGeneration: true,
  })

  const executionNames = (await contractFunctionInteraction.request()).calls.map(
    (call) => call.name,
  )

  let totalGateCount = 0
  const steps: ExecutionStep[] = []

  for (const step of result.executionSteps) {
    steps.push({
      id: steps.length + 1,
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    })
    totalGateCount += step.gateCount ?? 0
  }

  // Create table header
  console.log("\n" + "=".repeat(80))
  console.log("EXECUTION PROFILE: ", executionNames)
  console.log("=".repeat(80))

  // Table header
  console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
  console.log("│ ID  │ Method                               │ Gate Count  │")
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")

  // Table rows
  for (const step of steps) {
    const id = step.id.toString().padStart(3)
    const method = step.method.padEnd(36)
    const gateCount = step.gateCount.toString().padStart(11)
    console.log(`│ ${id} │ ${method} │ ${gateCount} │`)
  }

  // Table footer with total
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")
  const totalStr = totalGateCount.toString().padStart(11)
  console.log(`│     │ TOTAL                                │ ${totalStr} │`)
  console.log("└─────┴──────────────────────────────────────┴─────────────┘")
  console.log("=".repeat(80) + "\n")

  return { steps, totalGateCount }
}

/**
 * Profile a TxExecutionRequest directly using PXE.profileTx.
 * Use this for transactions that are built manually (e.g., recovery entrypoints)
 * instead of through ContractFunctionInteraction.
 *
 * @param pxe - The PXE instance
 * @param txRequest - The transaction execution request to profile
 * @param label - Optional label for the profile output (e.g., "entrypoint_propose_recovery")
 */
export const profileTxRequest = async (
  pxe: PXE,
  txRequest: TxExecutionRequest,
  label?: string,
): Promise<TxProfileResult> => {
  const result = await pxe.profileTx(txRequest, {
    profileMode: "gates",
    skipProofGeneration: true,
    scopes: "ALL_SCOPES",
  })

  let totalGateCount = 0
  const steps: ExecutionStep[] = []

  for (const step of result.executionSteps) {
    steps.push({
      id: steps.length + 1,
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    })
    totalGateCount += step.gateCount ?? 0
  }

  // Create table header
  console.log("\n" + "=".repeat(80))
  console.log("EXECUTION PROFILE: ", label ?? txRequest.functionSelector.toString())
  console.log("=".repeat(80))

  // Table header
  console.log("┌─────┬──────────────────────────────────────┬─────────────┐")
  console.log("│ ID  │ Method                               │ Gate Count  │")
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")

  // Table rows
  for (const step of steps) {
    const id = step.id.toString().padStart(3)
    const method = step.method.padEnd(36)
    const gateCount = step.gateCount.toString().padStart(11)
    console.log(`│ ${id} │ ${method} │ ${gateCount} │`)
  }

  // Table footer with total
  console.log("├─────┼──────────────────────────────────────┼─────────────┤")
  const totalStr = totalGateCount.toString().padStart(11)
  console.log(`│     │ TOTAL                                │ ${totalStr} │`)
  console.log("└─────┴──────────────────────────────────────┴─────────────┘")
  console.log("=".repeat(80) + "\n")

  return result
}
