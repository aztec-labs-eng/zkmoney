/**
 * Sender Discovery — mobile sender-side transport helpers (v2).
 *
 * Thin wrappers over `SenderDiscoveryAttestService` that handle HTTP shaping,
 * error-code mapping, and Grumpkin ECDH encryption of the sender address
 * for the recipient. The service owns App Attest state + assertion
 * generation; this module owns wire-level concerns.
 *
 * See PRIVACY_REFACTOR_PLAN_V2.md §9.2 for the caller contracts and full
 * error matrix (403 re_attest_required / 426 upgrade_required / 429
 * rate_limit_* / 401 bad_signature / network).
 *
 * Lifecycle: `configureSenderDiscoveryService(config)` MUST be called at
 * app startup (see `app/_layout.tsx`). All exported helpers call the
 * configured service internally.
 */

import { Point } from "@aztec/foundation/curves/grumpkin"
import { grumpkinEncrypt } from "@obsidion/sdk"
import {
  SenderDiscoveryAttestService,
  type DeviceRegistrationState,
  type RegisterResult,
  type SenderDiscoveryAttestConfig,
} from "../backend/SenderDiscoveryAttestService"

// ── Module-level singleton ──────────────────────────────────────────────────

let service: SenderDiscoveryAttestService | null = null

/**
 * Initialise the sender-discovery service with network + app-version config.
 * Call once at app startup. Subsequent calls replace the service and restart
 * the rotation timer.
 */
export function configureSenderDiscoveryService(config: SenderDiscoveryAttestConfig): void {
  if (service) {
    service.stopRotationTimer()
  }
  service = new SenderDiscoveryAttestService(config)
  service.startRotationTimer()
}

export function getSenderDiscoveryService(): SenderDiscoveryAttestService {
  if (!service) {
    throw new Error(
      "SenderDiscovery not configured — call configureSenderDiscoveryService at app startup",
    )
  }
  return service
}

// ── Device lifecycle ────────────────────────────────────────────────────────

/**
 * Register this device with the sender-discovery service.
 *
 * v2 signature drops `senderAddress` / attestation / keyId — the service
 * owns all of that now. `serviceUrl` is retained for call-site stability
 * with the app-level config constant; it must match the URL the service
 * was configured with.
 *
 * Returns a typed result the caller can pattern-match on. The app layer
 * is expected to surface `upgrade_required` as a "please update" UX.
 * `unsupported_device` (simulator) and `bad_signature` (client-bug) are
 * logged but otherwise silent. Transient / network failures get surfaced
 * so the caller can decide whether to retry.
 */
export async function registerDevice(serviceUrl: string): Promise<RegisterResult> {
  const svc = getSenderDiscoveryService()
  assertMatchingServiceUrl(svc, serviceUrl)
  return svc.register()
}

/**
 * Revoke the currently registered device.
 *
 * Returns a typed result — treat `unsupported` / `not_registered` / `ok`
 * as success, `upgrade_required` as a UX surface, everything else as a
 * warning to log.
 */
export async function revokeDevice(serviceUrl: string) {
  const svc = getSenderDiscoveryService()
  assertMatchingServiceUrl(svc, serviceUrl)
  return svc.revoke()
}

/**
 * Return the current device registration state. Replaces v1's boolean.
 *
 * - `"registered"`    : non-expired, not in the 3-day rotation window.
 * - `"needs_rotation"`: functional but within 3 days of expiry — the
 *   rotation timer is already handling this in the background; the caller
 *   can ignore or proactively re-register.
 * - `"not_registered"`: no local enrollment; caller should invoke
 *   `registerDevice()`.
 * - `"unsupported"`   : simulator or non-iOS device — sender flows are
 *   skipped silently (§9.7); polling still works for receivers.
 */
export async function isDeviceRegistered(): Promise<DeviceRegistrationState> {
  const svc = getSenderDiscoveryService()
  return svc.getRegistrationState()
}

// ── Announce transfer ───────────────────────────────────────────────────────

export interface AnnounceTransferResult {
  /** True if a row was accepted by the server. */
  announced: boolean
  /** Reason the announcement was skipped / dropped, if `announced` is false. */
  reason?:
    | "unsupported_device"
    | "rate_limit"
    | "upgrade_required"
    | "re_attest_required_after_retry"
    | "bad_signature"
    | "network_error"
}

/**
 * Announce a transfer to the sender-discovery service.
 *
 * Signature preserved from v1 — the `senderAddress` arg is still needed
 * locally (it's what we encrypt into the blob for the recipient); it
 * just never goes to the server (§2 of the plan).
 *
 * Fire-and-forget from the app layer's perspective: returns a richer
 * `AnnounceTransferResult` instead of throwing, so the caller can log or
 * metric the drop reason without blocking the user-facing send flow.
 */
export async function announceTransfer(
  senderAddress: string,
  recipientAddress: string,
  recipientTaggingPubKeyHex: string,
  serviceUrl: string,
): Promise<AnnounceTransferResult> {
  const svc = getSenderDiscoveryService()
  assertMatchingServiceUrl(svc, serviceUrl)

  if (!svc.isSupported()) {
    console.warn("[SenderDiscovery] skipping announcement — unsupported device (simulator)")
    return { announced: false, reason: "unsupported_device" }
  }

  // Encrypt sender address to recipient's Grumpkin tagging pubkey.
  const recipientPubKey = Point.fromString(recipientTaggingPubKeyHex)
  const encryptedSender = await grumpkinEncrypt(senderAddress, recipientPubKey)

  // recipientHash = domain-separated SHA-256 of the recipient address. The
  // mobile sender computes this locally for the wire and the clientDataHash
  // preimage; it matches `computeSenderHash` in the SDK.
  const recipientHash = await computeRecipientHash(recipientAddress)

  // Attempt #1.
  const first = await postTransfer(
    svc,
    serviceUrl,
    recipientHash,
    encryptedSender,
  )
  if (first.kind === "ok") return { announced: true }

  // Both `re_attest_required` and `device_not_found` are self-healed the same
  // way: clear any stale active enrollment, register fresh, retry once.
  //  - re_attest_required: server says our key exists but has expired.
  //  - device_not_found:   server has no row for our key at all (network
  //                        switch on the install, or backend DB wipe).
  if (first.kind === "re_attest_required" || first.kind === "device_not_found") {
    console.log(
      `[SenderDiscovery] server says ${first.kind} — re-registering + retrying once`,
    )
    const rotation = await svc.register()
    if (!rotation.ok) {
      if (rotation.reason === "upgrade_required") {
        return { announced: false, reason: "upgrade_required" }
      }
      console.warn(
        `[SenderDiscovery] re-registration during transfer retry failed: ${rotation.reason}`,
      )
      return { announced: false, reason: "network_error" }
    }
    const second = await postTransfer(svc, serviceUrl, recipientHash, encryptedSender)
    if (second.kind === "ok") return { announced: true }
    if (second.kind === "re_attest_required" || second.kind === "device_not_found") {
      console.warn(
        `[SenderDiscovery] ${second.kind} after re-registration — giving up this announcement`,
      )
      return { announced: false, reason: "re_attest_required_after_retry" }
    }
    return mapFailureToResult(second)
  }
  return mapFailureToResult(first)
}

// ── Internals ───────────────────────────────────────────────────────────────

type PostOutcome =
  | { kind: "ok" }
  | { kind: "re_attest_required" }
  | { kind: "device_not_found" }
  | { kind: "upgrade_required"; minVersion?: string }
  | { kind: "rate_limit"; code: string }
  | { kind: "bad_signature"; reason?: string }
  | { kind: "network_error"; status?: number; error?: string }

async function postTransfer(
  svc: SenderDiscoveryAttestService,
  serviceUrl: string,
  recipientHash: string,
  encryptedSender: string,
): Promise<PostOutcome> {
  const clientDataHash = svc.buildTransferHash({ recipientHash, encryptedSender })
  const signed = await svc.generateAssertion(clientDataHash)
  if (!signed) {
    // Service returns null when unsupported / not registered; should already
    // be caught by the caller's `isSupported` guard but be defensive.
    return { kind: "network_error", error: "assertion_unavailable" }
  }

  let res: Response
  try {
    res = await fetch(`${serviceUrl}/v2/transfer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-App-Version": svc.appVersion,
      },
      body: JSON.stringify({
        appAttestKeyId: signed.appAttestKeyId,
        recipientHash,
        encryptedSender,
        assertion: signed.assertion,
      }),
    })
  } catch (err) {
    console.warn("[SenderDiscovery] network error on /v2/transfer:", err)
    return { kind: "network_error", error: err instanceof Error ? err.message : String(err) }
  }

  if (res.ok) return { kind: "ok" }

  const body = await safeJson(res)
  if (res.status === 403 && body?.error === "re_attest_required") {
    return { kind: "re_attest_required" }
  }
  if (res.status === 403 && body?.error === "device_not_found") {
    // Backend has no row for our active key. Happens after a network switch
    // on a reused install, or after a backend DB wipe in dev/staging.
    return { kind: "device_not_found" }
  }
  if (res.status === 426 && body?.error === "upgrade_required") {
    return { kind: "upgrade_required", minVersion: body?.minVersion }
  }
  if (res.status === 429) {
    return { kind: "rate_limit", code: body?.error ?? "rate_limit" }
  }
  if (res.status === 401) {
    console.warn(
      `[SenderDiscovery] 401 bad_signature on /v2/transfer (${body?.reason ?? "unknown"}) — client-side bug`,
    )
    return { kind: "bad_signature", reason: body?.reason }
  }
  console.warn(`[SenderDiscovery] /v2/transfer failed ${res.status}: ${body?.error ?? res.statusText}`)
  return { kind: "network_error", status: res.status, error: body?.error }
}

function mapFailureToResult(f: PostOutcome): AnnounceTransferResult {
  switch (f.kind) {
    case "upgrade_required":
      return { announced: false, reason: "upgrade_required" }
    case "rate_limit":
      return { announced: false, reason: "rate_limit" }
    case "bad_signature":
      return { announced: false, reason: "bad_signature" }
    case "network_error":
      return { announced: false, reason: "network_error" }
    case "re_attest_required":
      return { announced: false, reason: "re_attest_required_after_retry" }
    case "device_not_found":
      // Reached here means self-heal was attempted and still failed. Roll
      // into the "re_attest_required_after_retry" bucket so the caller has
      // a consistent "we already tried once" signal.
      return { announced: false, reason: "re_attest_required_after_retry" }
    case "ok":
      return { announced: true }
  }
}

// Domain-separated SHA-256 of a lowercased L2 address. Matches the SDK's
// `computeSenderHash` — we duplicate the constant inline instead of importing
// so this module stays lightweight.
const SD_DOMAIN_SEPARATOR = "OBSIDION_SENDER_DISCOVERY:"

async function computeRecipientHash(address: string): Promise<string> {
  const { sha256 } = await import("@aztec/foundation/crypto/sha256")
  const bytes = sha256(
    Buffer.from(SD_DOMAIN_SEPARATOR + address.toLowerCase(), "utf-8"),
  )
  return Buffer.from(bytes).toString("hex")
}

async function safeJson(res: Response): Promise<any> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function assertMatchingServiceUrl(
  svc: SenderDiscoveryAttestService,
  serviceUrl: string,
): void {
  if (svc.serviceUrl !== serviceUrl) {
    throw new Error(
      `SenderDiscovery configured with different URL than call-site; did the app config change without reconfiguring?`,
    )
  }
}
