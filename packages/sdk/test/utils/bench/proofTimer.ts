/** Gates and real proving time of a transaction, which the sandbox's PXEs fake. */
import { Barretenberg, type BackendType } from "@aztec-foundation/bb.js"
import type { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

/** bb.js's backend: a browser's by default, or `NativeUnixSocket`. */
const BACKEND = (process.env.BENCH_BB ?? "WasmWorker") as BackendType
const THREADS = Number(process.env.BENCH_THREADS ?? 8)
const RUNS = 3

/** The gates of `payload`, and the median time to execute and prove it after one warm-up. */
export async function measureProof(
  wallet: Pick<ObsidionWalletTest, "profileTx" | "pxe">,
  payload: ExecutionPayload,
  as: { from: typeof NO_FROM; sendMessagesAs: AztecAddress; additionalScopes: AztecAddress[] },
): Promise<{ gates: number; proofMs: number }> {
  const { executionSteps } = await wallet.profileTx(payload, {
    ...as,
    profileMode: "gates",
    skipProofGeneration: true,
  })
  const gates = executionSteps.reduce((sum, step) => sum + (step.gateCount ?? 0), 0)

  await useBenchBackend()
  // Test PXEs fake their proofs, and only this needs a real one.
  const pxe = wallet.pxe as unknown as { proverEnabled: boolean }
  pxe.proverEnabled = true
  const times: number[] = []
  try {
    for (let run = 0; run <= RUNS; run++) {
      const { stats } = await wallet.profileTx(payload, {
        ...as,
        profileMode: "execution-steps",
        skipProofGeneration: false,
      })
      if (!stats.timings.proving) throw new Error("the PXE made no proof")
      if (run > 0) times.push(stats.timings.total)
    }
  } finally {
    pxe.proverEnabled = false
  }
  return { gates, proofMs: Math.round(times.sort((a, b) => a - b)[RUNS >> 1]!) }
}

let benchBackend: Promise<unknown> | undefined
/** Restarts bb.js once on the backend under test. */
const useBenchBackend = () =>
  (benchBackend ??= Barretenberg.destroySingleton().then(() =>
    Barretenberg.initSingleton({ backend: BACKEND, threads: THREADS }),
  ))
