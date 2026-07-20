/**
 * XmtpIdentityService — prepares the user's XMTP identity for signup/runtime.
 *
 * XMTP network errors are returned as errors, does not throw.
 */

import type { Fr } from "@aztec/aztec.js/fields"

import { XmtpClientManager } from "./XmtpClientManager"
import { logger } from "@obsidion/front-core"

export interface XmtpIdentityServiceOptions {
  /**
   * Optional override for the XMTP client manager (test seam). Defaults to
   * the singleton.
   */
  clientManager?: XmtpClientManager
}

export interface XmtpIdentity {
  xmtpAddress: string
}

export type XmtpIdentityPreparationResult =
  | { status: "ready"; identity: XmtpIdentity }
  | { status: "failed"; reason: string }

export class XmtpIdentityService {
  private readonly clientManager: XmtpClientManager

  constructor(opts: XmtpIdentityServiceOptions = {}) {
    this.clientManager = opts.clientManager ?? XmtpClientManager.getInstance()
  }

  /**
   * Create or load the XMTP client and return the derived identity. This does
   * not depend on the mutable tag or L2 address; the caller binds the returned
   * address into the `/register-tag` Schnorr preimage. Never throws — callers
   * read the result's `status` field.
   */
  async prepareXmtpIdentity(secret: Fr): Promise<XmtpIdentityPreparationResult> {
    try {
      const client = await this.clientManager.ensureClient(secret)
      if (!client) {
        return { status: "failed", reason: "XMTP client initialization failed" }
      }

      const state = this.clientManager.getState()
      const xmtpAddress = state.xmtpAddress
      if (!xmtpAddress) {
        return { status: "failed", reason: "client state missing xmtpAddress" }
      }

      return { status: "ready", identity: { xmtpAddress } }
    } catch (err) {
      logger.error("[XmtpIdentityService] identity preparation error:", err)
      return {
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }
}
