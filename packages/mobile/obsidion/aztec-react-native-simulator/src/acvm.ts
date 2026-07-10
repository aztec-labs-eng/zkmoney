import type { FunctionArtifactWithContractName } from "@aztec/stdlib/abi"
import type { NoirCompiledCircuitWithName } from "@aztec/stdlib/noir"
import { Fr } from "@aztec/foundation/curves/bn254"
import {
  type ForeignCallHandler,
  type ExecutionError,
  type ACVMRNJSI,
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

// Per-circuit witgen-window decomposition (begin / resume(native) /
// oracle-resolve / respPrep / deser) — one concise console line per circuit
// when the tx-timing benchmark is enabled. Rides the SAME env flag pair as
// the benchmark (`readTimingBenchFlag` in @obsidion/sdk), read inline here
// because this package must not depend on @obsidion/sdk (see the
// makeAbortError note below). babel-preset-expo inlines the EXPO_PUBLIC_*
// read at bundle time, so like the benchmark itself this needs a JS
// re-bundle to toggle. Off in non-benchmark builds by construction. The
// per-function/oracle timing this file CAPTURES (the `oracles` record on
// the result) always flows to the benchmark's simFunctions extraction
// regardless of this flag; the flag only gates the debug logging.
const ACVM_PERF_LOG: boolean =
  typeof process !== "undefined" &&
  !!process.env &&
  (process.env.OBSIDION_TX_TIMING_BENCH === "true" ||
    process.env.EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH === "true")

/**
 * Locally-defined `AbortError` factory + `checkAbort()` helper for the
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
 * Cooperative phase-boundary abort check. Reads the wallet's registered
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

  /**
   * @param acvmHandle Native ACVM JSI handle to bind witgen to. Omit for the
   * single-runtime default (`globalThis.__acvmnative`); the dual-generation
   * toolchain injects the per-generation handle (`resolveAcvmNative('__acvmnativeV4'|'…V5')`).
   */
  constructor(private readonly acvmHandle?: ACVMRNJSI) {}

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
    const res = await executeProtocolCircuit(acirBytes, witnessArray, this.acvmHandle)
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
      res = await beginExecuteUserCircuit(acirBytes, witnessPairs, this.acvmHandle)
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
    let resumeTotal = 0 // Σ native resumeExecuteUserCircuit JSI time
    let respPrepTotal = 0 // Σ oracle-response prep windows (incl. oracle resolution)
    // Per-oracle-name resolution durations (ms), keyed by request name. Upstream
    // `executePrivateFunction` reads this off the result as `acirExecutionResult.oracles`
    // (private_execution.ts ~:113) and folds it into `FunctionTiming.oracles`, which
    // the tx-timing benchmark sums into per-function `oracleMs`. We already measure
    // each call below; without returning it the benchmark sees oracleMs=0 and
    // attributes node-RPC wait to witgen. Shape: Record<name, { times: number[] }>.
    const oracles: Record<string, { times: number[] }> = {}

    // TIME: Oracle loop
    while (!res.done) {
      // per-iteration cooperative abort boundary. Checked before processing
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
        // Record the per-call resolution time (includes node-RPC wait for
        // getNotes / discovery / etc.) under its oracle name for the benchmark.
        if (!oracles[request.name]) oracles[request.name] = { times: [] }
        oracles[request.name].times.push(t_oracle_call_end - t_oracle_call_start)
        // console.log(
        //   `[Perf][Native][${funcName}] Oracle ${request.name}: ${(t_oracle_call_end - t_oracle_call_start).toFixed(1)}ms`,
        // );
      }
      const t_resp_prep_end = performance.now()
      respPrepTotal += t_resp_prep_end - t_resp_prep_start
      // console.log(
      //   `[Perf][Native][${funcName}] Oracle responses prep (round ${oracleCallCount}): ${(t_resp_prep_end - t_resp_prep_start).toFixed(1)}ms`,
      // );

      // TIME: Resume execution (JSI call)
      const t_resume_start = performance.now()
      try {
        res = await resumeExecuteUserCircuit(res.token, responses as any, this.acvmHandle)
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
      resumeTotal += t_resume_end - t_resume_start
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

    if (ACVM_PERF_LOG) {
      const beginMs = t_begin_end - t_begin_start
      const bytecodeMs = t_bytecode_end - t_bytecode_start
      const deserMs = t_deser_end - t_deser_start
      // Per-oracle-name resolution totals (the actual awaited oracle callback time).
      let oracleResolveTotal = 0
      const byName: string[] = []
      for (const [name, { times }] of Object.entries(oracles)) {
        const sum = times.reduce((a, b) => a + b, 0)
        oracleResolveTotal += sum
        byName.push(`${name}×${times.length}=${sum.toFixed(0)}`)
      }
      // gap = witgen window not in begin / resume / oracle-resolve / deser / bytecode.
      const gap = t_total - beginMs - resumeTotal - oracleResolveTotal - deserMs - bytecodeMs
      console.log(
        `[ACVMPerf] ${funcName} total=${t_total.toFixed(0)} begin=${beginMs.toFixed(0)} ` +
          `resume(native)=${resumeTotal.toFixed(0)} oracleResolve=${oracleResolveTotal.toFixed(0)} ` +
          `respPrep=${respPrepTotal.toFixed(0)} deser=${deserMs.toFixed(0)} bytecode=${bytecodeMs.toFixed(0)} ` +
          `gap=${gap.toFixed(0)} rounds=${oracleCallCount} | oracles: ${byName.join(" ") || "none"}`,
      )
    }

    return {
      partialWitness: partialWitnessMap,
      returnWitness: returnWitnessMap,
      oracles,
    }
  }
}
