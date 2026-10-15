/**
 * In-browser prover for the golden ticket circuit (`packages/contracts/circuits/golden_ticket`).
 * Same machinery as the zkJWT prover: ACVM/noirc_abi `web/` WASM builds for the witness, bb.js
 * UltraHonk for the proof. Default verifier target on both sides; the account-service verifies with
 * the key pinned in `@obsidion/core`.
 */
import { proveNoirCircuit, warmNoirProver, type NoirCircuit } from "../../platform/noirProver"

const goldenTicketCircuit = async (): Promise<NoirCircuit> => {
  const m = await import(
    "../../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json"
  )
  return (m.default ?? m) as unknown as NoirCircuit
}

/** Loads the circuit and the prover ahead of the proof, which needs the passkey's owner. */
export function warmGoldenTicketProver(): Promise<void> {
  return Promise.all([goldenTicketCircuit(), warmNoirProver()]).then(() => undefined)
}

export async function proveGoldenTicketInBrowser(
  inputs: Record<string, unknown>,
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  return proveNoirCircuit(await goldenTicketCircuit(), inputs, "golden-ticket")
}
