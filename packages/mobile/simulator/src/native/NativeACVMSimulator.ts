import type { ForeignCallHandler } from "@aztec/noir-protocol-circuits-types/types"
import type { FunctionArtifactWithContractName } from "@aztec/stdlib/abi"
import type { NoirCompiledCircuitWithName } from "@aztec/stdlib/noir"

import {
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
import type { ACIRCallback, ACIRExecutionResult } from "../private/acvm/acvm.js"
import type { ACVMWitness } from "../private/acvm/acvm_types.js"
import type { CircuitSimulator } from "../private/circuit_simulator.js"

export class NativeACVMSimulator implements CircuitSimulator {
  async executeProtocolCircuit(
    input: ACVMWitness,
    artifact: NoirCompiledCircuitWithName,
    callback: ForeignCallHandler | undefined,
  ) {
    if (callback) {
      // Protocol circuits are expected to have no oracles; ignore callback.
    }
    const witnessPairs = Array.from(input.entries())
    // Convert base64 string to Uint8Array
    const bytecodeStr = artifact.bytecode as unknown as string
    const buffer = Buffer.from(bytecodeStr, "base64")
    const acirBytes = new Uint8Array(buffer)
    const res = await executeProtocolCircuit(acirBytes, witnessPairs)
    if ((res as any).error) {
      throw new Error((res as any).error?.message || "ACVM native error")
    }
    const { witness, durationMs } = res as { witness: Array<[number, string]>; durationMs: number }
    return { status: 0, witness: new Map(witness), duration: durationMs } as any
  }

  async executeUserCircuit(
    input: ACVMWitness,
    artifact: FunctionArtifactWithContractName,
    callback: ACIRCallback,
  ): Promise<ACIRExecutionResult> {
    // Convert base64 string to Uint8Array
    const bytecodeStr = artifact.bytecode as unknown as string
    const buffer = Buffer.from(bytecodeStr, "base64")
    const acirBytes = new Uint8Array(buffer)
    const witnessPairs = Array.from(input.entries())
    let res = await beginExecuteUserCircuit(acirBytes, witnessPairs)
    while (!res.done) {
      // Convert ACIRCallback (Record<string, function>) to responses array
      const responses: ForeignCallOutput[] = []
      for (const request of res.requests) {
        const oracleFunc = callback[request.name]
        if (!oracleFunc) {
          throw new Error(`Oracle function ${request.name} not found`)
        }
        const result = await oracleFunc(...(request.args as any))
        responses.push(...result)
      }
      res = await resumeExecuteUserCircuit(res.token, responses as any)
    }

    console.log(`[NativeACVMSimulator] Raw result from native:`, {
      partialWitnessLength: res.partialWitness.length,
      returnWitnessLength: res.returnWitness.length,
      returnWitnessType: typeof res.returnWitness,
      returnWitnessIsArray: Array.isArray(res.returnWitness),
      returnWitness: res.returnWitness,
      partialWitnessSample: res.partialWitness.slice(0, 5),
    })

    // Convert partialWitness array to Map
    const partialWitnessMap = new Map(res.partialWitness)
    console.log(`[NativeACVMSimulator] Partial witness map size: ${partialWitnessMap.size}`)

    // Map returnWitness indices to their values from partialWitness
    const returnWitnessMap = new Map(
      res.returnWitness.map((witnessIndex) => {
        const value = partialWitnessMap.get(witnessIndex)
        console.log(`[NativeACVMSimulator] Looking up witness index ${witnessIndex}: ${value}`)
        if (value === undefined) {
          console.error(
            `[NativeACVMSimulator] ❌ Return witness ${witnessIndex} not found in partial witness`,
          )
          console.error(
            `[NativeACVMSimulator] Available witness indices:`,
            Array.from(partialWitnessMap.keys()),
          )
          throw new Error(`Return witness ${witnessIndex} not found in partial witness`)
        }
        return [witnessIndex, value]
      }),
    )

    console.log(`[NativeACVMSimulator] Return witness map:`, {
      size: returnWitnessMap.size,
      entries: Array.from(returnWitnessMap.entries()),
    })

    return {
      partialWitness: partialWitnessMap,
      returnWitness: returnWitnessMap,
    }
  }
}
