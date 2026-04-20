/**
 * XmtpBootstrapService — orchestrates the three things that must happen at
 * tag-registration time for XMTP messaging to work end-to-end:
 *
 *   1. Derive an XMTP signer from the user's Aztec secret
 *   2. Register an XMTP inbox on the XMTP identity ledger
 *      (via XmtpClientManager.bootstrap → Client.create)
 *   3. Write `tagHash → xmtpAddress` to the xmtp-registry backend so senders
 *      can resolve the recipient's inbox from their tag.
 *
 * Matches the "silent enrollment" posture used for sponsor ZK enrollment —
 * errors are logged, never thrown to the caller, so tag registration is
 * never blocked by XMTP infrastructure issues.
 *
 * Called from `OnboardingFlow.handleCreateAccount` (app/(tabs)/index.tsx)
 * once the user has completed account creation AND tag attestation.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import { normalizeTag } from "@obsidion/front-core"
import type { Fr } from "@aztec/aztec.js/fields"

import { AppAttest } from "../../../modules/app-attest"
import { XmtpClientManager } from "./XmtpClientManager"
import {
  XmtpRegistryClient,
  RegistryConflictError,
  computeTagHash,
  deriveRegistrationChallenge,
} from "./XmtpRegistryClient"

const STORAGE_KEY_REGISTERED_TAG = "xmtp.v1.registeredTag"

export interface XmtpBootstrapOptions {
  registryUrl: string
  /**
   * Optional override for the XMTP client manager (test seam). Defaults to
   * the singleton.
   */
  clientManager?: XmtpClientManager
}

export class XmtpBootstrapService {
  private readonly registry: XmtpRegistryClient
  private readonly clientManager: XmtpClientManager

  constructor(opts: XmtpBootstrapOptions) {
    this.registry = new XmtpRegistryClient(opts.registryUrl)
    this.clientManager = opts.clientManager ?? XmtpClientManager.getInstance()
  }

  /**
   * Idempotent XMTP bootstrap for the current account. Safe to call on every
   * app open — it short-circuits on a local "already registered" flag scoped
   * to the normalized tag.
   *
   * Never throws. Failures are logged. Returns a summary so the caller can
   * surface diagnostics in dev mode if desired.
   */
  async bootstrapForAccount(
    secret: Fr,
    rawTag: string,
  ): Promise<{ status: "skipped" | "registered" | "updated" | "failed"; reason?: string }> {
    const tag = normalizeTag(rawTag)
    if (!tag) {
      return { status: "failed", reason: "empty tag" }
    }

    try {
      const client = await this.clientManager.bootstrap(secret)
      if (!client) {
        return { status: "failed", reason: "XMTP client bootstrap failed" }
      }

      const alreadyRegisteredFor = await AsyncStorage.getItem(STORAGE_KEY_REGISTERED_TAG)
      if (alreadyRegisteredFor === tag) {
        return { status: "skipped", reason: "already registered for this tag" }
      }

      const state = this.clientManager.getState()
      const xmtpAddress = state.xmtpAddress
      const xmtpInboxId = state.inboxId
      if (!xmtpAddress || !xmtpInboxId) {
        return { status: "failed", reason: "client state missing address/inboxId" }
      }

      const tagHash = computeTagHash(tag)
      const clientDataHash = deriveRegistrationChallenge({
        tagHash,
        xmtpAddress,
        xmtpInboxId,
      })

      if (!AppAttest.isSupported()) {
        console.warn(
          "[XmtpBootstrapService] App Attest not supported — skipping registry write",
        )
        return { status: "failed", reason: "App Attest unsupported" }
      }

      const keyId = await AppAttest.generateKey()
      const attestation = await AppAttest.attestKey(keyId, clientDataHash)

      const res = await this.registry.register({
        tagHash,
        xmtpAddress,
        xmtpInboxId,
        attestation,
        keyId,
      })

      await AsyncStorage.setItem(STORAGE_KEY_REGISTERED_TAG, tag)
      // NOTE: we deliberately do not persist the XMTP App Attest keyId today.
      // It's consumed by the registry once during initial registration and
      // not needed until/unless we add an update/rotation flow (follow-up
      // work tracked in the brainstorm doc).
      return { status: res.status }
    } catch (err) {
      if (err instanceof RegistryConflictError) {
        console.warn(
          `[XmtpBootstrapService] registry conflict (${err.code}): ${err.message}`,
        )
        return { status: "failed", reason: err.code }
      }
      console.error("[XmtpBootstrapService] bootstrap error:", err)
      return {
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }
}
