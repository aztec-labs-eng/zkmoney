import type { Hex } from "viem"
import { signMessage } from "wagmi/actions"
import { ELIGIBILITY_SIGN_MESSAGE } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { wagmiConfig } from "../deposit/wagmi"
import { NotPastUserError } from "./pastUserProof"
import type { PastUserProofReply, PastUserProofRequest } from "./pastUserProof.worker"

export { NotPastUserError }

/** The old wallet signs the fixed message; the proof is made from that signature alone. */
export function signPastUserMessage(account: Hex): Promise<Hex> {
  return signMessage(wagmiConfig(), { account, message: ELIGIBILITY_SIGN_MESSAGE })
}

export function pastUserLeavesUrl(): string {
  return new URL(`${getConfig().accountServiceUrl}/domain/eligibility/leaves`, location.href).href
}

/** Proves in a one-shot worker that `signature` comes from a past user, for the subject `owner`. */
export function provePastUser(req: {
  signature: Hex
  owner: Hex
}): Promise<{ proof: Hex; publicInputs: string[] }> {
  const worker = new Worker(new URL("./pastUserProof.worker.ts", import.meta.url), {
    type: "module",
  })
  return new Promise<{ proof: Hex; publicInputs: string[] }>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<PastUserProofReply>) => {
      if (data.ok) resolve({ proof: data.proof, publicInputs: data.publicInputs })
      else {
        console.error("[past-user] proof failed:", data.error)
        reject(data.notPastUser ? new NotPastUserError() : new Error(data.error))
      }
    }
    worker.onerror = (event) => {
      console.error("[past-user] worker error", event.message, event.filename, event.lineno, event)
      reject(new Error(event.message || "The proving worker did not load."))
    }
    worker.postMessage({ ...req, leavesUrl: pastUserLeavesUrl() } satisfies PastUserProofRequest)
  }).finally(() => worker.terminate())
}
