import type { FunctionArtifactWithContractName } from "@aztec/stdlib/abi"
import type { NoirCompiledCircuitWithName } from "@aztec/stdlib/noir"
import { Fr } from "@aztec/foundation/curves/bn254"
import {
  type ForeignCallHandler,
  type ExecutionError,
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
import type {
  CircuitSimulator,
  ACVMWitness,
  ACIRCallback,
  ACIRExecutionResult,
} from "@aztec/simulator/client"
import { provingProgress } from "@obsidion/proving-progress"

let __protocolExecCount = 0
let __protocolExecTotalMs = 0

/**
 * Locally-defined `AbortError` factory + `checkAbort()` helper for U4 of the
 * cancel/speed-up plan. Mirrors `makeAbortError()` from
 * `@obsidion/sdk` (`packages/sdk/src/obsidion/cancel/abort.ts`); duplicated
 * here because the SDK's cancel barrel is not yet re-exported and the
 * mobile simulator should not depend on `@obsidion/sdk`. The wallet's outer
 * `sendTx` catch path recognizes this by `(err as Error).name === 'AbortError'`.
 */
function makeAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  return e
}

/**
 * Cooperative phase-boundary abort check (U4). Reads the wallet's registered
 * `ProvingOperationContext.abortController.signal` from the proving-progress
 * singleton and throws `AbortError` if it has fired. Defensive — does not rely
 * on `AbortSignal.throwIfAborted` (unverified on Hermes / RN 0.81).
 */
function checkAbort(): void {
  const ctx = provingProgress.getCurrentOperationContext()
  if (ctx?.abortController.signal.aborted === true) {
    throw makeAbortError()
  }
}

export class ACVMRNSimulator implements CircuitSimulator {
  private bytecodeCache = new Map<string, Uint8Array>()

  async executeProtocolCircuit(
    input: ACVMWitness,
    artifact: NoirCompiledCircuitWithName,
    callback: ForeignCallHandler | undefined,
  ) {
    checkAbort()
    if (input instanceof Promise) {
      input = await input
    }
    const t_total_start = performance.now()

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
    const res = await executeProtocolCircuit(acirBytes, witnessArray)
    const exec_ms = performance.now() - t_exec

    if ((res as any).error) {
      const errObj = (res as any).error
      const err = new Error(errObj?.message || "ACVM native error") as ExecutionError
      if (errObj?.rawAssertionPayload) {
        err.rawAssertionPayload = errObj.rawAssertionPayload
      }
      throw err
    }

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
    checkAbort()
    const funcName = artifact.name
    const t0 = performance.now()

    // TIME: Bytecode conversion
    const t_bytecode_start = performance.now()
    const bytecodeStr = artifact.bytecode as unknown as string
    const buffer = Buffer.from(bytecodeStr, "base64")
    const acirBytes = new Uint8Array(buffer)
    const t_bytecode_end = performance.now()
    // console.log(`[Perf][Native][${funcName}] Bytecode decode: ${(t_bytecode_end - t_bytecode_start).toFixed(1)}ms`);

    // TIME: Witness serialization
    const t_witness_start = performance.now()
    const witnessPairs = Array.from(input.entries())
    const t_witness_end = performance.now()
    // console.log(
    //   `[Perf][Native][${funcName}] Witness Array.from: ${(t_witness_end - t_witness_start).toFixed(1)}ms (${witnessPairs.length} entries)`,
    // );

    // TIME: Begin execution (JSI call)
    const t_begin_start = performance.now()
    let res: Awaited<ReturnType<typeof beginExecuteUserCircuit>>
    try {
      res = await beginExecuteUserCircuit(acirBytes, witnessPairs)
    } catch (err: any) {
      const msg = err?.message ?? (typeof err === "string" ? err : JSON.stringify(err))
      console.debug(`[ACVMRNSimulator] beginExecuteUserCircuit failed for ${funcName}: ${msg}`)
      const wrappedErr = new Error(`Circuit execution failed in ${funcName}: ${msg}`) as ExecutionError
      if (err?.rawAssertionPayload) {
        wrappedErr.rawAssertionPayload = err.rawAssertionPayload
      }
      throw wrappedErr
    }
    const t_begin_end = performance.now()
    // console.log(`[Perf][Native][${funcName}] beginExecuteUserCircuit: ${(t_begin_end - t_begin_start).toFixed(1)}ms`);

    let oracleCallCount = 0
    let totalOracleTime = 0

    // TIME: Oracle loop
    while (!res.done) {
      // U4: per-iteration cooperative abort boundary. Checked before processing
      // the next oracle request so a wallet `requestLocalCancel` propagates
      // out of the loop without firing further oracle calls or JSI resumes.
      checkAbort()
      oracleCallCount++
      const t_oracle_round_start = performance.now()

      // TIME: Response preparation
      const t_resp_prep_start = performance.now()
      const responses: ForeignCallOutput[] = []
      for (const request of res.requests) {
        const t_oracle_call_start = performance.now()
        // console.log(`[ACVMRNSimulator] [${funcName}] oracle round ${oracleCallCount}: ${request.name}`)
        const oracleFunc = callback[request.name]
        if (!oracleFunc) {
          throw new Error(`Oracle function ${request.name} not found`)
        }
        try {
          const result = await oracleFunc(...(request.args as any))
          responses.push(...result)
        } catch (err: any) {
          const msg = err?.message ?? (typeof err === "string" ? err : JSON.stringify(err))
          console.debug(
            `[ACVMRNSimulator] Oracle ${request.name} failed in ${funcName} (round ${oracleCallCount}): ${msg}`,
          )
          throw new Error(`Oracle ${request.name} failed in ${funcName}: ${msg}`)
        }
        const t_oracle_call_end = performance.now()
        // console.log(
        //   `[Perf][Native][${funcName}] Oracle ${request.name}: ${(t_oracle_call_end - t_oracle_call_start).toFixed(1)}ms`,
        // );
      }
      const t_resp_prep_end = performance.now()
      // console.log(
      //   `[Perf][Native][${funcName}] Oracle responses prep (round ${oracleCallCount}): ${(t_resp_prep_end - t_resp_prep_start).toFixed(1)}ms`,
      // );

      // TIME: Resume execution (JSI call)
      const t_resume_start = performance.now()
      try {
        res = await resumeExecuteUserCircuit(res.token, responses as any)
      } catch (err: any) {
        const msg = err?.message ?? (typeof err === "string" ? err : JSON.stringify(err))
        console.debug(
          `[ACVMRNSimulator] resumeExecuteUserCircuit failed for ${funcName} (round ${oracleCallCount}): ${msg}`,
        )
        const wrappedErr = new Error(`Circuit resume failed in ${funcName} (round ${oracleCallCount}): ${msg}`) as ExecutionError
        if (err?.rawAssertionPayload) {
          wrappedErr.rawAssertionPayload = err.rawAssertionPayload
        }
        throw wrappedErr
      }
      const t_resume_end = performance.now()
      // console.log(
      //   `[Perf][Native][${funcName}] resumeExecuteUserCircuit (round ${oracleCallCount}): ${(t_resume_end - t_resume_start).toFixed(1)}ms`,
      // );

      const t_oracle_round_end = performance.now()
      const roundTime = t_oracle_round_end - t_oracle_round_start
      totalOracleTime += roundTime
      // console.log(`[Perf][Native][${funcName}] Oracle round ${oracleCallCount} total: ${roundTime.toFixed(1)}ms`);
    }

    // console.log(
    //   `[Perf][Native][${funcName}] Total oracle rounds: ${oracleCallCount}, cumulative time: ${totalOracleTime.toFixed(1)}ms`,
    // );

    // TIME: Result deserialization
    const t_deser_start = performance.now()
    const partialWitnessMap = new Map(res.partialWitness)

    // Map returnWitness indices to their values from partialWitness
    const returnWitnessMap = new Map(
      res.returnWitness.map((witnessIndex) => {
        const value = partialWitnessMap.get(witnessIndex)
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
    const t_deser_end = performance.now()
    // console.log(`[Perf][Native][${funcName}] Result deserialization: ${(t_deser_end - t_deser_start).toFixed(1)}ms`);

    const t_total = performance.now() - t0

    return {
      partialWitness: partialWitnessMap,
      returnWitness: returnWitnessMap,
    }
  }
}
