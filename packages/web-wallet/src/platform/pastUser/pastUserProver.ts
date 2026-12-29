import type { Hex } from "viem"
import type { Config } from "wagmi"
import { signMessage } from "wagmi/actions"
import { ELIGIBILITY_SIGN_MESSAGE } from "@obsidion/core/constants"
import { WalletError, diagnosticText } from "@obsidion/core/errors"
import { zeroAddress } from "viem"
import type { PageIdentityConfig } from "@obsidion/front-core"
import { iosSettings } from "../barretenberg"
import type { PastUserProofReply, PastUserProofRequest } from "./pastUserProof.worker"

type ServiceConfig = Pick<PageIdentityConfig, "accountServiceUrl">

/** A proof and its four public inputs, as the account service takes them. */
export interface PastUserProof {
  proof: Hex
  publicInputs: [Hex, Hex, Hex, Hex]
}

/** The old wallet signs the fixed message; the proof is made from that signature alone. */
export function signPastUserMessage(wagmi: Config, account: Hex): Promise<Hex> {
  return signMessage(wagmi, { account, message: ELIGIBILITY_SIGN_MESSAGE })
}

export function pastUserLeavesUrl(config: ServiceConfig): string {
  return new URL(`${config.accountServiceUrl}/domain/eligibility/leaves`, location.href).href
}

/** Runs one request in a one-shot worker. */
function inWorker(req: PastUserProofRequest): Promise<PastUserProofReply & { ok: true }> {
  const worker = new Worker(new URL("./pastUserProof.worker.ts", import.meta.url), {
    type: "module",
  })
  return new Promise<PastUserProofReply & { ok: true }>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<PastUserProofReply>) => {
      if (data.ok) resolve(data)
      else {
        console.error("[past-user] worker failed:", data.error)
        reject(new WalletError(data.notPastUser ? "pastUser.notListed" : "unknown", data.error))
      }
    }
    worker.onerror = (event) => {
      // A worker script that fails to download fires a plain Event, with no text.
      const text = event instanceof ErrorEvent ? diagnosticText(event) : ""
      console.error("[past-user] worker error", text, event.filename, event.lineno, event)
      reject(new WalletError("unknown", text || "The proving worker did not load."))
    }
    worker.postMessage(req)
  }).finally(() => worker.terminate())
}

/** Proves that `signature` comes from a past user, for the subject `owner`. */
export async function provePastUser(
  config: ServiceConfig,
  req: { signature: Hex; owner: Hex },
): Promise<{ proof: Hex; publicInputs: string[] }> {
  const reply = await inWorker({
    kind: "prove",
    ...req,
    leavesUrl: pastUserLeavesUrl(config),
    ios: iosSettings(),
  })
  if (!("proof" in reply)) throw new WalletError("unknown", "The proving worker gave no proof.")
  return reply
}

/** Whether `address` is on the past-user list. The address stays in this browser. */
export async function lookupPastUser(config: ServiceConfig, address: Hex): Promise<boolean> {
  const reply = await inWorker({
    kind: "lookup",
    address,
    leavesUrl: pastUserLeavesUrl(config),
    ios: iosSettings(),
  })
  return "eligible" in reply && reply.eligible
}

/** `proving`'s proof, or `listed: false` when the wallet that signed is not on the past-user list. */
export async function pastUserListing<P extends object>(
  proving: Promise<P>,
): Promise<{ listed: false } | ({ listed: true } & P)> {
  try {
    return { listed: true, ...(await proving) }
  } catch (err) {
    if (err instanceof WalletError && err.code === "pastUser.notListed") return { listed: false }
    throw err
  }
}

/** Proves `signature` before any passkey exists: the proof names no owner, so it can earn one name grant. */
export async function provePastUserForGrant(
  config: ServiceConfig,
  signature: Hex,
): Promise<PastUserProof> {
  const { proof, publicInputs } = await provePastUser(config, { signature, owner: zeroAddress })
  return { proof, publicInputs: publicInputs as PastUserProof["publicInputs"] }
}
