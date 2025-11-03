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

let __protocolExecCount = 0
let __protocolExecTotalMs = 0

export class NativeACVMSimulator implements CircuitSimulator {
  async executeProtocolCircuit(
    input: ACVMWitness,
    artifact: NoirCompiledCircuitWithName,
    callback: ForeignCallHandler | undefined,
  ) {
    if (callback) {
      // Protocol circuits are expected to have no oracles; ignore callback.
    }
    // // DEBUG: Check input type
    // // eslint-disable-next-line no-console
    // console.log(`[NativeACVMSimulator.executeProtocolCircuit] Input type check:`, {
    //   isMap: input instanceof Map,
    //   isArray: Array.isArray(input),
    //   isObject: typeof input === "object",
    //   constructor: input?.constructor?.name,
    //   hasEntriesMethod: typeof (input as any)?.entries === "function",
    //   keys: input instanceof Map ? Array.from(input.keys()).slice(0, 5) : "NOT A MAP",
    // })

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
    __protocolExecCount += 1
    __protocolExecTotalMs += durationMs || 0
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Protocol] executeProtocolCircuit #${__protocolExecCount}: duration=${durationMs}ms, total=${__protocolExecTotalMs}ms`,
    )
    return { status: 0, witness: new Map(witness), duration: durationMs } as any
  }
  // async executeProtocolCircuit(
  //   input: ACVMWitness,
  //   artifact: NoirCompiledCircuitWithName,
  //   callback: ForeignCallHandler | undefined,
  // ) {
  //   // DEBUG: Check input type
  //   // console.log(`[NativeACVMSimulator.executeProtocolCircuit] Input type check:`, {
  //   //   isMap: input instanceof Map,
  //   //   isArray: Array.isArray(input),
  //   //   isObject: typeof input === "object",
  //   //   constructor: input?.constructor?.name,
  //   //   hasEntriesMethod: typeof (input as any)?.entries === "function",
  //   //   keys: input instanceof Map ? Array.from(input.keys()).slice(0, 5) : "NOT A MAP",
  //   // })

  //   const witnessPairs = Array.from(input.entries())
  //   // Convert base64 string to Uint8Array
  //   const bytecodeStr = artifact.bytecode as unknown as string
  //   const buffer = Buffer.from(bytecodeStr, "base64")
  //   const acirBytes = new Uint8Array(buffer)

  //   // Use the same begin/resume pattern as user circuits
  //   let res = await beginExecuteUserCircuit(acirBytes, witnessPairs)

  //   while (!res.done) {
  //     if (!callback) {
  //       throw new Error(`Protocol circuit requires foreign calls but no callback provided`)
  //     }

  //     // Convert ForeignCallHandler to responses array
  //     const responses: ForeignCallOutput[] = []
  //     // for (const request of res.requests) {
  //     //   const oracleFunc = callback[request.name]
  //     //   if (!oracleFunc) {
  //     //     throw new Error(`Oracle function ${request.name} not found in protocol callback`)
  //     //   }
  //     //   const result = await oracleFunc(...(request.args as any))
  //     //   responses.push(...result)
  //     // }
  //     for (const request of res.requests) {
  //       // console.log("request name", request.name)
  //       // callback is a function, not an object!
  //       const result = await callback(request.name, request.args as any)
  //       responses.push(...result)
  //     }
  //     res = await resumeExecuteUserCircuit(res.token, responses as any)
  //   }

  //   // Convert partialWitness array to Map
  //   const partialWitnessMap = new Map(res.partialWitness)

  //   // Map returnWitness indices to their values from partialWitness
  //   const returnWitnessMap = new Map(
  //     res.returnWitness.map((witnessIndex) => {
  //       const value = partialWitnessMap.get(witnessIndex)
  //       if (value === undefined) {
  //         throw new Error(`Return witness ${witnessIndex} not found in partial witness`)
  //       }
  //       return [witnessIndex, value]
  //     }),
  //   )

  //   // console.log(`[NativeACVMSimulator.executeProtocolCircuit] ✅ Execution complete:`, {
  //   //   partialWitnessSize: partialWitnessMap.size,
  //   //   returnWitnessSize: returnWitnessMap.size,
  //   // })

  //   const result = {
  //     witness: partialWitnessMap,
  //     duration: 0,
  //   }

  //   // console.log(`[NativeACVMSimulator.executeProtocolCircuit] Returning result:`, {
  //   //   hasWitness: !!result.witness,
  //   //   witnessType: result.witness?.constructor?.name,
  //   //   witnessSize: result.witness?.size,
  //   //   duration: result.duration,
  //   // })

  //   return result as any
  // }

  async executeUserCircuit(
    input: ACVMWitness,
    artifact: FunctionArtifactWithContractName,
    callback: ACIRCallback,
  ): Promise<ACIRExecutionResult> {
    // DEBUG: Check input type
    // console.log(`[NativeACVMSimulator.executeUserCircuit] Input type check:`, {
    //   isMap: input instanceof Map,
    //   isArray: Array.isArray(input),
    //   isObject: typeof input === "object",
    //   constructor: input?.constructor?.name,
    //   hasEntriesMethod: typeof (input as any)?.entries === "function",
    //   keys: input instanceof Map ? Array.from(input.keys()).slice(0, 5) : "NOT A MAP",
    //   sampleData: JSON.stringify(input).substring(0, 200),
    // })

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

    // COMMENTED OUT NOISY LOGS
    // console.log(`[NativeACVMSimulator] Raw result from native:`, {
    //   partialWitnessLength: res.partialWitness.length,
    //   returnWitnessLength: res.returnWitness.length,
    //   returnWitnessType: typeof res.returnWitness,
    //   returnWitnessIsArray: Array.isArray(res.returnWitness),
    //   returnWitness: res.returnWitness,
    //   partialWitnessSample: res.partialWitness.slice(0, 5),
    // })

    // Convert partialWitness array to Map
    const partialWitnessMap = new Map(res.partialWitness)
    // console.log(`[NativeACVMSimulator] Partial witness map size: ${partialWitnessMap.size}`)

    // Map returnWitness indices to their values from partialWitness
    const returnWitnessMap = new Map(
      res.returnWitness.map((witnessIndex) => {
        const value = partialWitnessMap.get(witnessIndex)
        // console.log(`[NativeACVMSimulator] Looking up witness index ${witnessIndex}: ${value}`)
        if (value === undefined) {
          // eslint-disable-next-line no-console
          console.error(
            `[NativeACVMSimulator] ❌ Return witness ${witnessIndex} not found in partial witness`,
          )
          // eslint-disable-next-line no-console
          console.error(
            `[NativeACVMSimulator] Available witness indices:`,
            Array.from(partialWitnessMap.keys()),
          )
          throw new Error(`Return witness ${witnessIndex} not found in partial witness`)
        }
        return [witnessIndex, value]
      }),
    )

    // console.log(`[NativeACVMSimulator] ✅ Execution complete:`, {
    //   partialWitnessSize: partialWitnessMap.size,
    //   returnWitnessSize: returnWitnessMap.size,
    // })

    return {
      partialWitness: partialWitnessMap,
      returnWitness: returnWitnessMap,
    }
  }
}
