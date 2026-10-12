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

const log = (msg: string, ...rest: unknown[]) => console.log(`[past-user] ${msg}`, ...rest)

self.onmessage = async ({ data }: MessageEvent<PastUserProofRequest>) => {
  let step = "load"
  try {
    log("loading circuit and leaves", data.leavesUrl)
    const [circuit, leaves] = await Promise.all([
      import("../../../../contracts/src/artifacts/target/eligibility/eligibility.json").then(
        (m) => (m.default ?? m) as unknown as NoirCircuit,
      ),
      // The list is served with an hour's cache; a dev stack regenerates it on every restart.
      fetch(data.leavesUrl, { cache: import.meta.env.DEV ? "no-cache" : "default" }).then(
        async (res) => {
          if (!res.ok) throw new Error(`The past-user list did not load (HTTP ${res.status}).`)
          return new Uint8Array(await res.arrayBuffer())
        },
      ),
    ])
    log(`loaded circuit and ${leaves.length / 32} leaves (${leaves.length} bytes)`)
    step = "inputs"
    const inputs = await pastUserInputs({ signature: data.signature, owner: data.owner, leaves })
    log("inputs built", { merkle_root: inputs.merkle_root, owner: inputs.owner })
    step = "prove"
    const { proof, publicInputs } = await proveNoirCircuit(circuit, inputs, "past-user")
    log("proved", { publicInputs })
    self.postMessage({
      ok: true,
      proof: bytesToHex(proof),
      publicInputs,
    } satisfies PastUserProofReply)
  } catch (err) {
    console.error(`[past-user] failed at ${step}`, err)
    self.postMessage({
      ok: false,
      notPastUser: err instanceof NotPastUserError,
      error: `${step}: ${err instanceof Error ? err.message : String(err)}`,
    } satisfies PastUserProofReply)
  }
}
