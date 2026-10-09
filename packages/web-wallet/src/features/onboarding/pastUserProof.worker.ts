/// <reference lib="webworker" />
import { bytesToHex, type Hex } from "viem"
import { proveNoirCircuit, type NoirCircuit } from "../../platform/noirProver"
import { NotPastUserError, pastUserInputs } from "./pastUserProof"

export interface PastUserProofRequest {
  signature: Hex
  owner: Hex
  leavesUrl: string
}

export type PastUserProofReply =
  | { ok: true; proof: Hex; publicInputs: string[] }
  | { ok: false; notPastUser: boolean; error: string }

self.onmessage = async ({ data }: MessageEvent<PastUserProofRequest>) => {
  try {
    const [circuit, leaves] = await Promise.all([
      import("../../../../contracts/src/artifacts/target/eligibility/eligibility.json").then(
        (m) => (m.default ?? m) as unknown as NoirCircuit,
      ),
      fetch(data.leavesUrl).then(async (res) => {
        if (!res.ok) throw new Error(`The past-user list did not load (HTTP ${res.status}).`)
        return new Uint8Array(await res.arrayBuffer())
      }),
    ])
    const inputs = await pastUserInputs({ signature: data.signature, owner: data.owner, leaves })
    const { proof, publicInputs } = await proveNoirCircuit(circuit, inputs, "past-user")
    self.postMessage({
      ok: true,
      proof: bytesToHex(proof),
      publicInputs,
    } satisfies PastUserProofReply)
  } catch (err) {
    self.postMessage({
      ok: false,
      notPastUser: err instanceof NotPastUserError,
      error: err instanceof Error ? err.message : String(err),
    } satisfies PastUserProofReply)
  }
}
