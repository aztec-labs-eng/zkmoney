import { recoverAddress } from "viem"
import type { Hex } from "viem"
import type { Request } from "express"
import { BOOTSTRAP_SIGNATURE_HEADER } from "@obsidion/core/constants"

import type { CredentialKind, CredentialVerifier } from "./credential.js"

export { BOOTSTRAP_SIGNATURE_HEADER }

export class BootstrapKeyCredential implements CredentialVerifier {
  readonly kind: CredentialKind = "bootstrap-key"

  claims(req: Request): boolean {
    return Boolean(req.header(BOOTSTRAP_SIGNATURE_HEADER))
  }

  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const signature = req.header(BOOTSTRAP_SIGNATURE_HEADER)?.trim()
    if (!signature) throw new Error("missing bootstrap-key credentials")

    const address = await recoverAddress({
      hash: `0x${clientDataHash.toString("hex")}` as Hex,
      signature: signature as Hex,
    })
    return { subject: address.toLowerCase() }
  }
}
