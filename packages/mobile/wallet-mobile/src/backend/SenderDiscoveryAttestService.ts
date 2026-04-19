/**
 * SenderDiscoveryAttestService — sender-discovery App Attest wrapper.
 *
 * Mirrors the shape of `TagAttestService`: wraps the shared
 * `modules/app-attest` native primitive, persists state via the shared
 * `AppAttestStorage` singleton, and owns the sender-discovery-specific
 * lifecycle (register, rotation, assertion generation, revoke).
 *
 * See `PRIVACY_REFACTOR_PLAN.md` §9.1 (service design), §9.2 (caller
 * contracts), §9.6 (reset interaction), §9.7 (simulator behavior), §9.8
 * (cross-consumer coordination with sponsor + tag), §4.1 client contract
 * for idempotent retry.
 *
 * **Storage model (two slots):**
 *   - `active`  : confirmed enrollment. `generateAssertion` signs under this.
 *   - `pending` : bytes attested but not yet server-confirmed. Replayed on
 *                 subsequent `register()` calls for lost-response recovery
 *                 and rotation. Cleared on 401/409 (stale bytes) or when
 *                 the current network/appVersion no longer match what the
 *                 pending blob was attested against.
 *
 * The two slots are the key to not stomping a still-valid active enrollment
 * during a failed rotation attempt.
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
import { AppAttest } from "../../modules/app-attest"
import {
  AppAttestStorage,
  type ActiveSenderDiscoveryEnrollment,
  type PendingSenderDiscoveryEnrollment,
} from "./appAttest/AppAttestStorage"
import { asyncStorageAdapter } from "./adapters/AsyncStorageAdapter"

export type DeviceRegistrationState =
  | "registered" // non-expired active enrollment, not in rotation window
  | "needs_rotation" // active exists but within 3 days of expiry
  | "not_registered" // no active enrollment (pending may or may not exist)
  | "unsupported" // simulator or non-iOS — all sender-discovery flows are no-ops

/**
 * Discriminated result of `register()`. The utility wrapper in
 * `utils/senderDiscovery.ts` and the rotation-retry path in
 * `announceTransfer` both pattern-match on `reason`.
 */
export type RegisterResult =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: "unsupported" }
  | {
      ok: false
      reason: "upgrade_required"
      minVersion?: string
      currentVersion?: string
    }
  | { ok: false; reason: "conflict"; detail?: string }
  | { ok: false; reason: "bad_signature"; detail?: string }
  | { ok: false; reason: "transient_error"; status?: number; detail?: string }

/** Discriminated result of `revoke()`. */
export type RevokeResult =
  | { ok: true }
  | { ok: false; reason: "unsupported" }
  | { ok: false; reason: "not_registered" }
  | {
      ok: false
      reason: "upgrade_required"
      minVersion?: string
      currentVersion?: string
    }
  | { ok: false; reason: "bad_signature"; detail?: string }
  | { ok: false; reason: "transient_error"; status?: number; detail?: string }

export interface SenderDiscoveryAttestConfig {
  /** L2 network tag — one of "sandbox" / "testnet" / "mainnet" (§C.0). */
  network: "sandbox" | "testnet" | "mainnet"
  /** Canonical app version — must match the value sent in `X-App-Version`. §4.5 / §C.0. */
  appVersion: string
  /** Sender-discovery service base URL (without trailing slash). */
  serviceUrl: string
}

const THREE_DAYS_SEC = 3 * 24 * 60 * 60
const ONE_DAY_MS = 24 * 60 * 60 * 1000
// "_V1" is a protocol version for the clientDataHash preimage layout — not
// the client app version. Kept here for future preimage-format evolution.
// Must match the backend's src/appAttest/clientDataHash.ts byte-for-byte.
const DS_REGISTER = "OBSIDION_SENDER_DISCOVERY_V1:REGISTER:"
const DS_TRANSFER = "OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:"
const DS_REVOKE = "OBSIDION_SENDER_DISCOVERY_V1:REVOKE:"

export class SenderDiscoveryAttestService {
  private rotationTimer: ReturnType<typeof setInterval> | null = null

  constructor(private config: SenderDiscoveryAttestConfig) {}

  /** Canonical app version used in signed preimages and the `X-App-Version` header. */
  get appVersion(): string {
    return this.config.appVersion
  }

  /** Network tag used in signed preimages. */
  get network(): "sandbox" | "testnet" | "mainnet" {
    return this.config.network
  }

  /** Backend base URL. */
  get serviceUrl(): string {
    return this.config.serviceUrl
  }

  // ── Support / state queries ────────────────────────────────────────────────

  isSupported(): boolean {
    return AppAttest.isSupported()
  }

  async getExpiresAt(): Promise<number | null> {
    const active = await this.storage().getSenderDiscoveryActive()
    return active?.expiresAt ?? null
  }

  async getRegistrationState(): Promise<DeviceRegistrationState> {
    if (!this.isSupported()) return "unsupported"
    const active = await this.storage().getSenderDiscoveryActive()
    if (!active) return "not_registered"
    // Network-drift guard: an active enrollment bound to a different network
    // is useless — the current backend has no row for this key. Drop the
    // stale row so the app-layer flow re-registers cleanly on this backend.
    // (Prod is mainnet-only, but dev/staging installs switched via
    // EXPO_PUBLIC_NETWORK would otherwise wedge until expiry/reset.)
    if (active.network !== this.config.network) {
      await this.storage().clearSenderDiscoveryActive()
      return "not_registered"
    }
    const nowSec = Math.floor(Date.now() / 1000)
    if (active.expiresAt <= nowSec) return "not_registered"
    if (active.expiresAt - nowSec <= THREE_DAYS_SEC) return "needs_rotation"
    return "registered"
  }

  // ── Register ────────────────────────────────────────────────────────────────

  /**
   * Generate (or replay) an attestation and POST to `/register`.
   *
   * **Flow (per §4.1 client contract):**
   * 1. If a `pending` enrollment exists AND its (network, appVersion) match
   *    the current config, replay those bytes — this recovers from lost
   *    responses without re-attesting.
   * 2. If `pending` exists but config drifted, discard (stale bytes would
   *    fail the server's version-bound attestation check).
   * 3. Otherwise, generate a fresh key, attest it, and persist the bytes
   *    as `pending` BEFORE the POST so the next retry has something to
   *    replay.
   * 4. POST. On 2xx, promote `pending` → `active` with the server's
   *    `expiresAt` and clear pending. Other responses either clear pending
   *    (for 401/409 where the bytes are definitively dead) or leave it for
   *    retry (transient errors).
   *
   * **Does not touch `active`** except on 2xx success. This is load-bearing
   * for rotation: if a rotation attempt fails, the existing active key
   * stays valid for announcements.
   */
  async register(): Promise<RegisterResult> {
    if (!this.isSupported()) return { ok: false, reason: "unsupported" }

    let pending = await this.storage().getSenderDiscoveryPending()
    if (
      pending &&
      (pending.network !== this.config.network ||
        pending.appVersion !== this.config.appVersion)
    ) {
      // Config drifted since the pending was saved. The attestation blob is
      // bound to the stale (network, appVersion) pair and would fail the
      // server's nonce-extension check.
      await this.storage().clearSenderDiscoveryPending()
      pending = null
    }

    let keyId: string
    let attestationBlob: string
    if (pending) {
      keyId = pending.appAttestKeyId
      attestationBlob = pending.attestationBlob
    } else {
      keyId = await AppAttest.generateKey()
      const clientDataHashBuf = this.buildHash(
        DS_REGISTER,
        this.config.network,
        this.config.appVersion,
        keyId,
      )
      attestationBlob = await AppAttest.attestKey(
        keyId,
        Buffer.from(clientDataHashBuf).toString("base64"),
      )
      // Persist BEFORE the POST. If the network call drops the response,
      // the next register() call finds this and replays.
      await this.storage().saveSenderDiscoveryPending({
        appAttestKeyId: keyId,
        attestationBlob,
        network: this.config.network,
        appVersion: this.config.appVersion,
      })
    }

    let res: Response
    try {
      res = await fetch(`${this.config.serviceUrl}/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-App-Version": this.config.appVersion,
        },
        body: JSON.stringify({
          appAttestKeyId: keyId,
          attestation: attestationBlob,
        }),
      })
    } catch (err) {
      // Network error. Leave pending so the next call replays the same bytes.
      return {
        ok: false,
        reason: "transient_error",
        detail: err instanceof Error ? err.message : String(err),
      }
    }

    if (res.ok) {
      const { expiresAt } = (await res.json()) as { ok: true; expiresAt: number }
      await this.storage().saveSenderDiscoveryActive({
        appAttestKeyId: keyId,
        attestationBlob,
        network: this.config.network,
        appVersion: this.config.appVersion,
        expiresAt,
      })
      await this.storage().clearSenderDiscoveryPending()
      return { ok: true, expiresAt }
    }

    const body = await safeJson(res)

    if (res.status === 426) {
      // Pending bytes remain usable: once the binary is upgraded,
      // `config.appVersion` changes and the pending's stale-version check
      // at the top of register() discards the bytes. Don't clear here.
      return {
        ok: false,
        reason: "upgrade_required",
        minVersion: body?.minVersion,
        currentVersion: body?.currentVersion,
      }
    }

    if (res.status === 409) {
      // Local pending state is unrecoverable for this keyId. Wipe so the
      // next call mints a fresh key rather than replaying into the same 409.
      await this.storage().clearSenderDiscoveryPending()
      return {
        ok: false,
        reason: "conflict",
        detail: body?.error ?? "conflict",
      }
    }

    if (res.status === 401) {
      // The pending bytes failed the server's attestation verification —
      // either the blob was cryptographically invalid (shouldn't happen for
      // freshly-attested bytes), or the (network, appVersion) drift guard
      // above missed an edge case. Either way the bytes are dead; don't
      // replay them forever.
      await this.storage().clearSenderDiscoveryPending()
      return {
        ok: false,
        reason: "bad_signature",
        detail: body?.reason ?? body?.error,
      }
    }

    // 500-class or unknown. Leave pending for retry.
    return {
      ok: false,
      reason: "transient_error",
      status: res.status,
      detail: body?.error ?? res.statusText,
    }
  }

  // ── Per-announcement assertion ──────────────────────────────────────────────

  /**
   * Generate an assertion over a caller-supplied `clientDataHash`. Signs
   * under the currently ACTIVE enrollment — never under a pending one,
   * since the server has no record of a pending key yet.
   *
   * Returns `null` if the device is unsupported or not actively registered.
   */
  async generateAssertion(
    clientDataHash: Buffer,
  ): Promise<{ appAttestKeyId: string; assertion: string } | null> {
    if (!this.isSupported()) return null
    const active = await this.storage().getSenderDiscoveryActive()
    if (!active) return null

    const assertion = await AppAttest.generateAssertion(
      active.appAttestKeyId,
      clientDataHash.toString("base64"),
    )
    return { appAttestKeyId: active.appAttestKeyId, assertion }
  }

  // ── Preimage builders exposed for the transport layer ───────────────────────

  /** Build `clientDataHash_transfer` per Appendix C.2. */
  buildTransferHash(params: { recipientHash: string; encryptedSender: string }): Buffer {
    const innerHash = sha256(Buffer.from(params.encryptedSender, "utf-8"))
    const preimage = Buffer.concat([
      Buffer.from(DS_TRANSFER, "utf-8"),
      Buffer.from(this.config.network, "utf-8"),
      Buffer.from(":", "utf-8"),
      Buffer.from(this.config.appVersion, "utf-8"),
      Buffer.from(":", "utf-8"),
      Buffer.from(params.recipientHash, "utf-8"),
      Buffer.from(innerHash),
    ])
    return Buffer.from(sha256(preimage))
  }

  /** Build `clientDataHash_revoke` per Appendix C.3. */
  buildRevokeHash(appAttestKeyId: string): Buffer {
    return this.buildHash(DS_REVOKE, this.config.network, this.config.appVersion, appAttestKeyId)
  }

  // ── Revoke ──────────────────────────────────────────────────────────────────

  /**
   * Self-revoke the currently-active device. Generates a fresh assertion
   * over the REVOKE preimage and POSTs `/device/revoke`. Semantically
   * idempotent on the server side (§4.4). Soft-succeeds only on the
   * specific `401 replay` case.
   */
  async revoke(): Promise<RevokeResult> {
    if (!this.isSupported()) return { ok: false, reason: "unsupported" }
    const active = await this.storage().getSenderDiscoveryActive()
    if (!active) return { ok: false, reason: "not_registered" }

    const clientDataHash = this.buildRevokeHash(active.appAttestKeyId)
    const assertion = await AppAttest.generateAssertion(
      active.appAttestKeyId,
      clientDataHash.toString("base64"),
    )

    let res: Response
    try {
      res = await fetch(`${this.config.serviceUrl}/device/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-App-Version": this.config.appVersion,
        },
        body: JSON.stringify({ appAttestKeyId: active.appAttestKeyId, assertion }),
      })
    } catch (err) {
      return {
        ok: false,
        reason: "transient_error",
        detail: err instanceof Error ? err.message : String(err),
      }
    }

    if (res.ok) return { ok: true }

    const body = await safeJson(res)

    // The only 401 that counts as soft-success is the narrow
    // "already-revoked second-attempt replay" case (§4.4). `bad_signature`
    // is a real client bug — propagate.
    if (res.status === 401 && body?.error === "replay") return { ok: true }

    if (res.status === 426) {
      return {
        ok: false,
        reason: "upgrade_required",
        minVersion: body?.minVersion,
        currentVersion: body?.currentVersion,
      }
    }

    if (res.status === 401) {
      return {
        ok: false,
        reason: "bad_signature",
        detail: body?.reason ?? body?.error,
      }
    }

    return {
      ok: false,
      reason: "transient_error",
      status: res.status,
      detail: body?.error ?? res.statusText,
    }
  }

  // ── Rotation timer ──────────────────────────────────────────────────────────

  /**
   * Start a daily background check. Ticks fire when either:
   *  - the active enrollment is within 3 days of `expiresAt`
   *    (`state === "needs_rotation"`), or
   *  - a pending enrollment from a previously-failed attempt exists
   *    (the replay path picks up where we left off).
   *
   * Never tears down the active enrollment on rotation failure — the
   * two-slot storage model keeps active valid until a new one is
   * server-confirmed.
   *
   * No-op on simulator / unsupported devices (§9.7). Idempotent.
   */
  startRotationTimer(): void {
    if (!this.isSupported()) return
    if (this.rotationTimer) return

    const tick = async () => {
      try {
        const state = await this.getRegistrationState()
        const pending = await this.storage().getSenderDiscoveryPending()
        if (state === "needs_rotation" || pending) {
          const result = await this.register()
          if (!result.ok) {
            console.warn(`[SenderDiscoveryAttest] rotation tick: ${result.reason}`)
          }
        }
      } catch (err) {
        console.warn("[SenderDiscoveryAttest] rotation check failed:", err)
      }
    }

    void tick()
    this.rotationTimer = setInterval(tick, ONE_DAY_MS)
  }

  stopRotationTimer(): void {
    if (this.rotationTimer) {
      clearInterval(this.rotationTimer)
      this.rotationTimer = null
    }
  }

  // ── Internals ───────────────────────────────────────────────────────────────

  private storage(): AppAttestStorage {
    return AppAttestStorage.get(asyncStorageAdapter)
  }

  /**
   * Canonical preimage builder for REGISTER and REVOKE (both share the same
   * shape: `domainSep || network || ":" || appVersion || ":" || appAttestKeyId`).
   * TRANSFER has a distinct layout and uses its own builder above.
   */
  private buildHash(
    domainSeparator: string,
    network: string,
    appVersion: string,
    appAttestKeyId: string,
  ): Buffer {
    const preimage = Buffer.concat([
      Buffer.from(domainSeparator, "utf-8"),
      Buffer.from(network, "utf-8"),
      Buffer.from(":", "utf-8"),
      Buffer.from(appVersion, "utf-8"),
      Buffer.from(":", "utf-8"),
      Buffer.from(appAttestKeyId, "utf-8"),
    ])
    return Buffer.from(sha256(preimage))
  }
}

async function safeJson(
  res: Response,
): Promise<{ error?: string; reason?: string; minVersion?: string; currentVersion?: string } | null> {
  try {
    return (await res.json()) as {
      error?: string
      reason?: string
      minVersion?: string
      currentVersion?: string
    }
  } catch {
    return null
  }
}
