/**
 * XmtpBootstrapService — thin wrapper around `XmtpClientManager.bootstrap`
 * that returns the derived `xmtpAddress` and assigned `inboxId` so the
 * onboarding flow can include them in the ens-gateway tag registration
 * payload.
 *
 * Previously this service also called the retiring `xmtp-registry` backend
 * with an App Attest assertion. That path is gone: the tag is now bound to
 * the XMTP identity atomically in `POST /register-tag` via a Schnorr
 * signature over a preimage that includes `xmtpAddress`. See
 * `docs/plans/2026-04-20-005-feat-xmtp-identity-consolidation-plan.md`.
 *
 * The idempotency guard (`STORAGE_KEY_REGISTERED_TAG`) and silent-failure
 * posture are preserved: call this on every launch — if the client was
 * already bootstrapped it short-circuits to the cached state; XMTP network
 * failures are reported via the return value, not thrown.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import { normalizeTag } from "@obsidion/front-core"
import type { Fr } from "@aztec/aztec.js/fields"

import { XmtpClientManager } from "./XmtpClientManager"

const STORAGE_KEY_REGISTERED_TAG = "xmtp.v1.registeredTag"

export interface XmtpBootstrapOptions {
  /**
   * Optional override for the XMTP client manager (test seam). Defaults to
   * the singleton.
   */
  clientManager?: XmtpClientManager
}

export interface XmtpIdentity {
  xmtpAddress: string
  xmtpInboxId: string
}

export type XmtpBootstrapResult =
  | { status: "registered"; identity: XmtpIdentity }
  | { status: "skipped"; identity: XmtpIdentity }
  | { status: "failed"; reason: string }

export class XmtpBootstrapService {
  private readonly clientManager: XmtpClientManager

  constructor(opts: XmtpBootstrapOptions = {}) {
    this.clientManager = opts.clientManager ?? XmtpClientManager.getInstance()
  }

  /**
   * Bootstrap the XMTP client and return the derived identity so the caller
   * can include it in the `/register-tag` body. Never throws — callers read
   * the result's `status` field.
   *
   * The idempotency flag is scoped to the tag and is set on a successful
   * `/register-tag` by the caller (not by this service), so repeated
   * bootstraps for the same tag short-circuit to `skipped` on subsequent
   * launches without touching the XMTP network twice.
   */
  async bootstrapForAccount(
    secret: Fr,
    rawTag: string,
  ): Promise<XmtpBootstrapResult> {
    const tag = normalizeTag(rawTag)
    if (!tag) {
      return { status: "failed", reason: "empty tag" }
    }

    try {
      const client = await this.clientManager.bootstrap(secret)
      if (!client) {
        return { status: "failed", reason: "XMTP client bootstrap failed" }
      }

      const state = this.clientManager.getState()
      const xmtpAddress = state.xmtpAddress
      const xmtpInboxId = state.inboxId
      if (!xmtpAddress || !xmtpInboxId) {
        return { status: "failed", reason: "client state missing address/inboxId" }
      }

      const identity: XmtpIdentity = { xmtpAddress, xmtpInboxId }
      const alreadyRegisteredFor = await AsyncStorage.getItem(STORAGE_KEY_REGISTERED_TAG)
      if (alreadyRegisteredFor === tag) {
        return { status: "skipped", identity }
      }

      return { status: "registered", identity }
    } catch (err) {
      console.error("[XmtpBootstrapService] bootstrap error:", err)
      return {
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * Mark the XMTP binding as persisted on the ens-gateway side. Called by the
   * onboarding flow after `/register-tag` succeeds so subsequent launches can
   * short-circuit. Safe to call repeatedly.
   */
  async markRegistered(rawTag: string): Promise<void> {
    const tag = normalizeTag(rawTag)
    if (!tag) return
    await AsyncStorage.setItem(STORAGE_KEY_REGISTERED_TAG, tag)
  }
}
