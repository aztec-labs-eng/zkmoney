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

/** Runs one request in a one-shot worker. */
function inWorker(
  req: PastUserProofRequest,
  signal?: AbortSignal,
): Promise<PastUserProofReply & { ok: true }> {
  const aborted = () => signal?.reason ?? new DOMException("The check was cancelled.", "AbortError")
  if (signal?.aborted) return Promise.reject(aborted())
  const worker = new Worker(new URL("./pastUserProof.worker.ts", import.meta.url), {
    type: "module",
  })
  let onAbort: (() => void) | undefined
  return new Promise<PastUserProofReply & { ok: true }>((resolve, reject) => {
    onAbort = () => reject(aborted())
    signal?.addEventListener("abort", onAbort, { once: true })
    worker.onmessage = ({ data }: MessageEvent<PastUserProofReply>) => {
      if (data.ok) resolve(data)
      else {
        console.error("[past-user] worker failed:", data.error)
        reject(data.notPastUser ? new NotPastUserError() : new Error(data.error))
      }
    }
    worker.onerror = (event) => {
      console.error("[past-user] worker error", event.message, event.filename, event.lineno, event)
      reject(new Error(event.message || "The proving worker did not load."))
    }
    worker.onmessageerror = () => reject(new Error("The proving worker gave an unreadable reply."))
    worker.postMessage(req)
  }).finally(() => {
    if (onAbort) signal?.removeEventListener("abort", onAbort)
    worker.terminate()
  })
}

/** Proves that `signature` comes from a past user, for the subject `owner`. */
export async function provePastUser(
  req: { signature: Hex; owner: Hex },
  signal?: AbortSignal,
): Promise<{ proof: Hex; publicInputs: string[] }> {
  const reply = await inWorker({ kind: "prove", ...req, leavesUrl: pastUserLeavesUrl() }, signal)
  if (!("proof" in reply)) throw new Error("The proving worker gave no proof.")
  return reply
}

/** Whether `address` is on the past-user list. The address stays in this browser. */
export async function lookupPastUser(address: Hex, signal?: AbortSignal): Promise<boolean> {
  const reply = await inWorker({ kind: "lookup", address, leavesUrl: pastUserLeavesUrl() }, signal)
  return "eligible" in reply && reply.eligible
}
