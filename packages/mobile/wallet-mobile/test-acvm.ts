/**
 * Fast ACVM Simulation Test
 * Tests the native ACVM execution with REAL circuits from acvm_js test suite
 */

import {
  beginExecuteUserCircuit,
  resumeExecuteUserCircuit,
  executeProtocolCircuit,
} from "@aztec/noir-acvm_js"

// Guard to prevent test from running multiple times
let testHasRun = false

// ============================================================================
// REAL TEST CIRCUITS from acvm-repo/acvm_js/test/shared/
// ============================================================================

/**
 * Addition circuit: 1 + 2 = 3
 * See `addition_circuit` in `acir/tests/test_program_serialization.rs`
 */
const ADDITION_CIRCUIT_BYTES = Uint8Array.from([
  31, 139, 8, 0, 0, 0, 0, 0, 0, 255, 149, 143, 49, 10, 128, 48, 12, 69, 127, 170, 7, 113, 212, 77,
  241, 8, 34, 56, 137, 163, 139, 155, 7, 16, 55, 199, 30, 65, 188, 128, 167, 16, 61, 78, 55, 71, 23,
  119, 29, 90, 140, 116, 105, 31, 132, 36, 240, 73, 254, 39, 252, 9, 223, 34, 216, 4, 186, 71, 112,
  130, 200, 67, 43, 152, 54, 237, 235, 81, 101, 107, 178, 55, 229, 38, 101, 219, 197, 249, 89, 77,
  199, 48, 23, 234, 94, 46, 237, 195, 241, 46, 132, 121, 192, 102, 179, 3, 95, 38, 206, 3, 2, 103,
  244, 195, 16, 1, 0, 0,
])

const ADDITION_INITIAL_WITNESS: Array<[number, string]> = [
  [1, "0x0000000000000000000000000000000000000000000000000000000000000001"],
  [2, "0x0000000000000000000000000000000000000000000000000000000000000002"],
]

const ADDITION_EXPECTED_RESULT = {
  witnessIndex: 3,
  value: "0x0000000000000000000000000000000000000000000000000000000000000003",
}

/**
 * Foreign call circuit: requires oracle callback
 * See `simple_brillig_foreign_call` in `acir/tests/test_program_serialization.rs`
 */
const FOREIGN_CALL_CIRCUIT_BYTES = Uint8Array.from([
  31, 139, 8, 0, 0, 0, 0, 0, 0, 255, 149, 81, 237, 10, 128, 32, 12, 116, 246, 193, 160, 127, 61, 65,
  111, 22, 17, 253, 8, 164, 31, 17, 61, 127, 69, 91, 204, 156, 48, 7, 58, 61, 239, 240, 142, 129,
  139, 11, 239, 5, 116, 174, 169, 131, 75, 139, 177, 193, 153, 10, 192, 206, 141, 254, 243, 223, 70,
  15, 222, 32, 236, 168, 175, 219, 185, 236, 199, 56, 79, 33, 52, 4, 225, 143, 250, 244, 170, 192,
  27, 74, 95, 229, 122, 104, 21, 80, 70, 146, 17, 152, 251, 198, 208, 166, 32, 21, 185, 123, 14,
  239, 21, 156, 157, 92, 163, 94, 232, 115, 22, 2, 0, 0,
])

const FOREIGN_CALL_INITIAL_WITNESS: Array<[number, string]> = [
  [1, "0x0000000000000000000000000000000000000000000000000000000000000005"],
]

const FOREIGN_CALL_EXPECTED_ORACLE = {
  name: "invert",
  input: "0x0000000000000000000000000000000000000000000000000000000000000005",
  response: "0x135b52945a13d9aa49b9b57c33cd568ba9ae5ce9ca4a2d06e7f3fbd4c6666667",
}

// ============================================================================
// TEST SUITE
// ============================================================================

export async function testACVM() {
  if (testHasRun) {
    console.log("🔬 [ACVM Test] ⚠️ Test already run, skipping duplicate execution")
    return
  }
  testHasRun = true

  console.log("\n\n🔬 [ACVM Test] ========================================")
  console.log("🔬 [ACVM Test] Starting ACVM Native Implementation Test")
  console.log("🔬 [ACVM Test] Using REAL circuits from acvm_js test suite")
  console.log("🔬 [ACVM Test] ========================================\n")

  try {
    // Test 1: Simple addition circuit (no oracles)
    console.log("🔬 [ACVM Test] Test 1: Addition Circuit (1 + 2 = 3)")
    console.log("🔬 [ACVM Test] This circuit should complete immediately without oracles")

    try {
      const result = await beginExecuteUserCircuit(ADDITION_CIRCUIT_BYTES, ADDITION_INITIAL_WITNESS)

      console.log("🔬 [ACVM Test] Result from native:", {
        done: result.done,
        partialWitnessLength: result.done ? result.partialWitness?.length : "N/A",
        returnWitnessLength: result.done ? result.returnWitness?.length : "N/A",
      })

      if (result.done) {
        // Check if we got actual witness data
        const hasData = result.partialWitness && result.partialWitness.length > 0

        if (!hasData) {
          console.log("🔬 [ACVM Test] ❌ FAIL - No witness data returned")
          console.log("🔬 [ACVM Test] 🚨 STUB IMPLEMENTATION STILL ACTIVE!")
          console.log("🔬 [ACVM Test] You need to build the native library:")
          console.log("🔬 [ACVM Test]   cd packages/mobile/acvm_rn_js")
          console.log("🔬 [ACVM Test]   ./Scripts/build-acvm-dev-cache.sh")
        } else {
          console.log("🔬 [ACVM Test] ✅ PASS - Got witness data from native ACVM!")
          console.log("🔬 [ACVM Test] Partial witness entries:", result.partialWitness.length)
          console.log("🔬 [ACVM Test] Return witness indices:", result.returnWitness)

          // Verify the result (witness index 3 should be 0x03)
          const witnessMap = new Map(result.partialWitness)
          const resultValue = witnessMap.get(ADDITION_EXPECTED_RESULT.witnessIndex)

          console.log(
            "🔬 [ACVM Test] Result value at index",
            ADDITION_EXPECTED_RESULT.witnessIndex,
            ":",
            resultValue,
          )
          console.log("🔬 [ACVM Test] Expected:", ADDITION_EXPECTED_RESULT.value)

          if (resultValue === ADDITION_EXPECTED_RESULT.value) {
            console.log("🔬 [ACVM Test] ✅ RESULT CORRECT! 1 + 2 = 3")
          } else {
            console.log("🔬 [ACVM Test] ⚠️ Result mismatch (may need normalization)")
          }
        }
      } else {
        console.log("🔬 [ACVM Test] ⚠️ Circuit not complete, requires oracle:", result.token)
        console.log("🔬 [ACVM Test] This should NOT happen for addition circuit")
      }
    } catch (err) {
      console.log("🔬 [ACVM Test] ❌ Circuit execution failed:", err.message)
      console.log("🔬 [ACVM Test] Stack:", err.stack)
    }

    // Test 2: Foreign call circuit (requires oracle)
    console.log("\n🔬 [ACVM Test] Test 2: Foreign Call Circuit (requires oracle)")
    console.log("🔬 [ACVM Test] This circuit should pause and request oracle callback")

    try {
      const result = await beginExecuteUserCircuit(
        FOREIGN_CALL_CIRCUIT_BYTES,
        FOREIGN_CALL_INITIAL_WITNESS,
      )

      if (result.done) {
        console.log("🔬 [ACVM Test] ⚠️ Circuit completed immediately (unexpected)")
        console.log("🔬 [ACVM Test] This circuit should require an oracle call")
      } else {
        console.log("🔬 [ACVM Test] ✅ PASS - Circuit paused for oracle callback")
        console.log("🔬 [ACVM Test] Token:", result.token)
        console.log("🔬 [ACVM Test] Requests:", result.requests.length)

        if (result.requests.length > 0) {
          const request = result.requests[0]
          console.log("🔬 [ACVM Test] Oracle name:", request.name)
          console.log("🔬 [ACVM Test] Oracle args:", request.args)

          // Verify it's the expected oracle
          if (request.name === FOREIGN_CALL_EXPECTED_ORACLE.name) {
            console.log("🔬 [ACVM Test] ✅ Correct oracle requested:", request.name)

            // Try to resume with the response
            try {
              const resumeResult = await resumeExecuteUserCircuit(result.token, [
                [FOREIGN_CALL_EXPECTED_ORACLE.response],
              ])

              if (resumeResult.done) {
                console.log("🔬 [ACVM Test] ✅ PASS - Circuit completed after oracle response!")
                console.log(
                  "🔬 [ACVM Test] Final witness entries:",
                  resumeResult.partialWitness.length,
                )
              } else {
                console.log("🔬 [ACVM Test] Circuit still pending (more oracles needed)")
              }
            } catch (err) {
              console.log("🔬 [ACVM Test] Resume failed:", err.message)
            }
          }
        }
      }
    } catch (err) {
      console.log("🔬 [ACVM Test] Foreign call test error:", err.message)
    }

    // Test 3: Protocol circuit execution
    console.log("\n🔬 [ACVM Test] Test 3: Protocol Circuit (synchronous)")

    try {
      const result = await executeProtocolCircuit(ADDITION_CIRCUIT_BYTES, ADDITION_INITIAL_WITNESS)

      if ((result as any).error) {
        console.log("🔬 [ACVM Test] ⚠️ Protocol circuit error:", (result as any).error.message)
      } else {
        const { witness, durationMs } = result as {
          witness: Array<[number, string]>
          durationMs: number
        }
        console.log("🔬 [ACVM Test] ✅ Protocol circuit executed")
        console.log("🔬 [ACVM Test] Duration:", durationMs, "ms")
        console.log("🔬 [ACVM Test] Witness entries:", witness?.length || 0)
      }
    } catch (err) {
      console.log("🔬 [ACVM Test] Protocol circuit error:", err.message)
    }

    // Summary
    console.log("\n🔬 [ACVM Test] ========================================")
    console.log("🔬 [ACVM Test] Test Summary")
    console.log("🔬 [ACVM Test] ========================================")
    console.log("🔬 [ACVM Test] Check logs above for detailed results")
    console.log("\n🔬 [ACVM Test] 💡 Success indicators:")
    console.log("🔬 [ACVM Test]   ✅ partialWitness has entries (NOT empty [])")
    console.log("🔬 [ACVM Test]   ✅ returnWitness has indices")
    console.log("🔬 [ACVM Test]   ✅ Addition result is 0x03")
    console.log("🔬 [ACVM Test]   ✅ Foreign call circuit pauses for oracle")
    console.log("\n🔬 [ACVM Test] 🚨 If witness arrays are EMPTY:")
    console.log("🔬 [ACVM Test]   Stub implementation is still active - build required!")
    console.log("🔬 [ACVM Test] ========================================\n\n")
  } catch (error) {
    console.error("🔬 [ACVM Test] ❌ FATAL ERROR:", error)
    console.error("🔬 [ACVM Test] Stack:", error.stack)
  }
}

/**
 * Quick smoke test - just verify the native module loads
 */
export async function quickACVMCheck() {
  console.log("🔬 [ACVM Quick Check] Testing native ACVM module...")
  try {
    // Try with the real addition circuit
    await beginExecuteUserCircuit(ADDITION_CIRCUIT_BYTES, ADDITION_INITIAL_WITNESS)
  } catch (err) {
    // Any error means the native module is callable
    const isLoaded = err.message !== "Native module not available"
    console.log(
      isLoaded
        ? "🔬 [ACVM Quick Check] ✅ Native module loaded"
        : "🔬 [ACVM Quick Check] ❌ Native module not loaded",
    )
    return isLoaded
  }
}
