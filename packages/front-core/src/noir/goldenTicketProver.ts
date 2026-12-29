/**
 * In-browser prover for the golden ticket circuit (`packages/contracts/circuits/golden_ticket`), on
 * `proveNoirCircuit`. Default verifier target on both sides; the account-service verifies with the
 * key pinned in `@obsidion/core`.
 */
import type { GoldenTicketProver, PlatformTelemetry } from "../engine/page/page"
import {
  proveNoirCircuit,
  warmNoirProver,
  type NoirBackend,
  type NoirCircuit,
  type NoirProofLap,
  type NoirWasm,
} from "./noirProver"

const goldenTicketCircuit = async (): Promise<NoirCircuit> => {
  const m = await import("@obsidion/contracts/artifacts/target/golden_ticket/golden_ticket.json")
  return (m.default ?? m) as unknown as NoirCircuit
}

type Telemetry = Pick<PlatformTelemetry, "onboardingEvent">

/**
 * The page's golden ticket prover, over its witness wasm and its bb.js instance; each proof reports
 * on `telemetry`, timed on the page's `now`.
 */
export function browserGoldenTicketProver(
  wasm: NoirWasm,
  backend: NoirBackend,
  telemetry: Telemetry,
  now: () => number,
): GoldenTicketProver {
  return {
    warm: () =>
      Promise.all([goldenTicketCircuit(), warmNoirProver(wasm, backend)]).then(() => undefined),
    prove: (inputs) => proveGoldenTicketInBrowser(inputs, wasm, backend, telemetry, now),
  }
}

async function proveGoldenTicketInBrowser(
  inputs: Record<string, unknown>,
  wasm: NoirWasm,
  backend: NoirBackend,
  telemetry: Telemetry,
  now: () => number,
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  const circuit = await goldenTicketCircuit()
  const laps: Partial<Record<NoirProofLap, number>> = {}
  const started = now()
  let status = "failed"
  try {
    const result = await proveNoirCircuit(circuit, inputs, "golden-ticket", {
      wasm,
      backend,
      now,
      onLap: (lap, ms) => (laps[lap] = ms),
    })
    status = "ok"
    return result
  } finally {
    // Each phase's own duration; a failed proof reports the phases it finished. No device class:
    // this event leaves the device before the consent answer.
    const between = (from?: number, to?: number) =>
      from === undefined || to === undefined ? undefined : to - from
    telemetry.onboardingEvent("golden_ticket_proof", {
      status,
      wasm_ms: laps.wasm,
      witness_ms: between(laps.wasm, laps.witness),
      backend_ms: between(laps.witness, laps.backend),
      prove_ms: between(laps.backend, laps.proof),
      total_ms: Math.round(now() - started),
    })
  }
}
