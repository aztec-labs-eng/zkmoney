import {
  ContractFunctionInteraction,
  SimulateInteractionOptions,
  DeployMethod,
} from "@aztec/aztec.js/contracts"

export async function profileInteraction(
  interaction: ContractFunctionInteraction | DeployMethod,
  options: SimulateInteractionOptions,
): Promise<void> {
  const result = await interaction.profile({
    ...options,
    profileMode: "gates",
    skipProofGeneration: true,
  })

  const executionNames = (await interaction.request()).calls.map((call) => call.name)
  logProfileResult(result.executionSteps, executionNames)
}

function logProfileResult(
  executionSteps: { functionName: string; gateCount?: number }[],
  label: string | string[],
): void {
  let totalGateCount = 0
  const steps: { id: number; method: string; gateCount: number }[] = []

  for (const step of executionSteps) {
    steps.push({
      id: steps.length + 1,
      method: step.functionName,
      gateCount: step.gateCount ?? 0,
    })
    totalGateCount += step.gateCount ?? 0
  }

  // Create table header
  console.log("\n" + "=".repeat(80))
  console.log("EXECUTION PROFILE: ", label)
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
