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

export interface PastUserProof {
  proof: Hex
  publicInputs: [Hex, Hex, Hex, Hex]
}

export function signPastUserMessage(wagmi: Config, account: Hex): Promise<Hex> {
  return signMessage(wagmi, { account, message: ELIGIBILITY_SIGN_MESSAGE })
}

export function pastUserLeavesUrl(config: ServiceConfig): string {
  return new URL(`${config.accountServiceUrl}/domain/eligibility/leaves`, location.href).href
}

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
      const text = event instanceof ErrorEvent ? diagnosticText(event) : ""
      console.error("[past-user] worker error", text, event.filename, event.lineno, event)
      reject(new WalletError("unknown", text || "The proving worker did not load."))
    }
    worker.postMessage(req)
  }).finally(() => worker.terminate())
}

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

export async function lookupPastUser(config: ServiceConfig, address: Hex): Promise<boolean> {
  const reply = await inWorker({
    kind: "lookup",
    address,
    leavesUrl: pastUserLeavesUrl(config),
    ios: iosSettings(),
  })
  return "eligible" in reply && reply.eligible
}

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

export async function provePastUserForGrant(
  config: ServiceConfig,
  signature: Hex,
): Promise<PastUserProof> {
  const { proof, publicInputs } = await provePastUser(config, { signature, owner: zeroAddress })
  return { proof, publicInputs: publicInputs as PastUserProof["publicInputs"] }
}
