/**
 * XmtpIdentityService — prepares the user's XMTP identity for signup.
 *
 * It returns the derived `xmtpAddress` so the onboarding registration flow can
 * bind that address to the tagging key in the ens-gateway payload. The local
 * XMTP inbox id stays inside `XmtpClientManager`; messaging by tag only needs
 * the address.
 *
 * Previously this service also called the retiring `xmtp-registry` backend
 * with an App Attest assertion. That path is gone: the tag is now bound to
 * the XMTP identity atomically in `POST /register-tag` via a Schnorr
 * signature over a preimage that includes `xmtpAddress`. See
 * `docs/plans/2026-04-20-005-feat-xmtp-identity-consolidation-plan.md`.
 *
 * XMTP network failures are reported via the return value, not thrown, so
 * callers can block signup with the normal registration error path.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import { normalizeTag } from "@obsidion/front-core"
import type { Fr } from "@aztec/aztec.js/fields"

import { XmtpClientManager } from "./XmtpClientManager"

const STORAGE_KEY_REGISTERED_TAG = "xmtp.v1.registeredTag"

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
      console.error("[XmtpIdentityService] identity preparation error:", err)
      return {
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * Mark the XMTP binding as persisted on the ens-gateway side. Called by the
   * onboarding flow after `/register-tag` succeeds. Safe to call repeatedly.
   */
  async markRegistered(rawTag: string): Promise<void> {
    const tag = normalizeTag(rawTag)
    if (!tag) return
    await AsyncStorage.setItem(STORAGE_KEY_REGISTERED_TAG, tag)
  }

  /**
   * Read the tag last persisted via `markRegistered`, or `null` if onboarding
   * hasn't completed. Used by `XmtpInboxReceiverDriverMount` to build the
   * `currentAccount.tag` field the receiver needs.
   */
  async getRegisteredTag(): Promise<string | null> {
    return AsyncStorage.getItem(STORAGE_KEY_REGISTERED_TAG)
  }
}
