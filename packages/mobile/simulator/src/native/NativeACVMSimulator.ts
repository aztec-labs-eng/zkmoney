import type { ForeignCallHandler } from "@aztec/noir-protocol-circuits-types/types"
import type { FunctionArtifactWithContractName } from "@aztec/stdlib/abi"
import type { NoirCompiledCircuitWithName } from "@aztec/stdlib/noir"
import { Fr } from "@aztec/foundation/fields"

import {
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  executeProtocolCircuitBinary,
  resumeExecuteUserCircuit,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
import type { ACIRCallback, ACIRExecutionResult } from "../private/acvm/acvm.js"
import type { ACVMWitness } from "../private/acvm/acvm_types.js"
import type { CircuitSimulator } from "../private/circuit_simulator.js"

let __protocolExecCount = 0
let __protocolExecTotalMs = 0

export class NativeACVMSimulator implements CircuitSimulator {
  private bytecodeCache = new Map<string, Uint8Array>()

  async executeProtocolCircuit(
    input: ACVMWitness,
    artifact: NoirCompiledCircuitWithName,
    callback: ForeignCallHandler | undefined,
  ) {
    console.log("executeProtocolCircuit...")
    const t_total_start = performance.now()

    if (callback) {
      // Protocol circuits are expected to have no oracles; ignore callback.
    }

    // Step 1: Convert WitnessMap to witness array (hex strings)
    const t_witness_convert = performance.now()
    const witnessPairs = Array.from(input.entries())
    const witnessArray: Array<[number, string]> = witnessPairs.map(([idx, value]) => {
      // value can be Fr or string
      let hexValue: string
      if (typeof value === "string") {
        hexValue = value.startsWith("0x") ? value : `0x${value}`
      } else if ((value as any).toBuffer) {
        hexValue = `0x${(value as any).toBuffer().toString("hex")}`
      } else {
        throw new Error("Invalid witness value type")
      }
      return [idx, hexValue]
    })
    const witness_convert_ms = performance.now() - t_witness_convert

    // Step 2: Decode base64 bytecode to Uint8Array
    // const t_bytecode_decode = performance.now()
    // const bytecodeStr = artifact.bytecode as unknown as string
    // const buffer = Buffer.from(bytecodeStr, "base64")
    // const acirBytes = new Uint8Array(buffer)
    // const bytecode_decode_ms = performance.now() - t_bytecode_decode

    // const t_bytecode_decode = performance.now()
    // const bytecodeStr = artifact.bytecode as unknown as string

    // let acirBytes = this.bytecodeCache.get(bytecodeStr)
    // if (!acirBytes) {
    //   const buffer = Buffer.from(bytecodeStr, "base64")
    //   acirBytes = new Uint8Array(buffer)
    //   this.bytecodeCache.set(bytecodeStr, acirBytes)
    // }
    // const bytecode_decode_ms = performance.now() - t_bytecode_decode

    // Step 2: Optimized bytecode decode with name-based caching
    const t_bytecode_decode = performance.now()
    const circuitName = artifact.name // ← Use name as key!

    let acirBytes = this.bytecodeCache.get(circuitName)
    if (!acirBytes) {
      const bytecodeStr = artifact.bytecode as unknown as string
      const buffer = Buffer.from(bytecodeStr, "base64")
      acirBytes = new Uint8Array(buffer)
      this.bytecodeCache.set(circuitName, acirBytes)
    }
    const bytecode_decode_ms = performance.now() - t_bytecode_decode

    // Step 3: Execute protocol circuit via BINARY JSI path (NO HEX DECODING! ~1.5s saved)
    const t_exec = performance.now()
    const res = await executeProtocolCircuitBinary(acirBytes, witnessArray)
    const exec_ms = performance.now() - t_exec

    if ((res as any).error) {
      throw new Error((res as any).error?.message || "ACVM native error")
    }

    // // Step 4: Decode binary witness to Map<number, Fr>
    // // Binary format: 4 bytes (big-endian u32 index) + 32 bytes (field element)
    // const t_map_convert = performance.now()
    // const witnessMap: Map<number, any> = new Map()
    // const { witnessBinary } = res
    // let offset = 0
    // while (offset + 36 <= witnessBinary.length) {
    //   // Read index (4 bytes, big-endian)
    //   const index =
    //     (witnessBinary[offset] << 24) |
    //     (witnessBinary[offset + 1] << 16) |
    //     (witnessBinary[offset + 2] << 8) |
    //     witnessBinary[offset + 3]
    //   offset += 4

    //   // Read field element (32 bytes) and convert to Fr
    //   const fieldBytes = witnessBinary.slice(offset, offset + 32)
    //   const fr = Fr.fromBuffer(Buffer.from(fieldBytes))
    //   witnessMap.set(index, fr)
    //   offset += 32
    // }
    // const map_convert_ms = performance.now() - t_map_convert
    // Step 4: Decode binary witness to Map<number, Fr> (OPTIMIZED!)
    const t_map_convert = performance.now()
    const witnessMap: Map<number, Fr> = new Map()
    const { witnessBinary } = res

    // Pre-allocate buffer for reuse
    const fieldBuffer = Buffer.allocUnsafe(32)
    let offset = 0

    while (offset + 36 <= witnessBinary.length) {
      // Read index (4 bytes, big-endian)
      const index =
        (witnessBinary[offset] << 24) |
        (witnessBinary[offset + 1] << 16) |
        (witnessBinary[offset + 2] << 8) |
        witnessBinary[offset + 3]
      offset += 4

      // Copy field bytes to reused buffer (FAST! No allocation!)
      fieldBuffer.set(witnessBinary.subarray(offset, offset + 32))
      const fr = Fr.fromBuffer(fieldBuffer)
      witnessMap.set(index, fr)
      offset += 32
    }
    const map_convert_ms = performance.now() - t_map_convert
    const { durationMs } = res

    const total_ms = performance.now() - t_total_start

    __protocolExecCount += 1
    __protocolExecTotalMs += durationMs || 0
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Protocol] executeProtocolCircuit #${__protocolExecCount}: duration=${durationMs}ms, total=${__protocolExecTotalMs}ms`,
    )
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Overhead] witness_convert=${witness_convert_ms.toFixed(1)}ms bytecode_decode=${bytecode_decode_ms.toFixed(1)}ms exec=${exec_ms.toFixed(1)}ms map_convert=${map_convert_ms.toFixed(1)}ms TOTAL=${total_ms.toFixed(1)}ms`,
    )

    return {
      status: 0,
      witness: witnessMap,
      duration: durationMs,
      // ⚡ OPTIMIZATION: Attach binary witness for fast abiDecode path
      // This allows abiDecodeBinary to skip the expensive hex→binary conversion (~130ms saved!)
      witnessBinary: witnessBinary,
    } as any
  }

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
