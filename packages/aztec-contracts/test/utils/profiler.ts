// import {
//   ContractFunctionInteraction,
//   DeployMethod,
//   DeployOptions,
//   SendMethodOptions,
// } from "@aztec/aztec.js/contracts"

import {
  ContractFunctionInteraction,
  DeployMethod,
  DeployOptions,
  ProfileInteractionOptions,
  SendInteractionOptions,
  SimulateInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { SendOptions } from "@aztec/aztec.js/wallet"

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
}
