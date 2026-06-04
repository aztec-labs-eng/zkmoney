/**
 * StealthAddressRegistrationService — HTTP client for the gateway's
 * `POST /register-address` endpoint (Unit 5).
 *
 * Submits a client-derived odd-nonce stealth address for the gateway to watch.
 * On a 2xx the address is confirmed watched and may be revealed/funded; any
 * non-2xx is surfaced as a typed {@link AddressRegistrationError} carrying the
 * gateway's distinct error `code` so the caller can route the failure
 * (re-enroll, fix rollup config, retry) rather than guessing.
 *
 * Pure HTTP — no contract calls — so it lives in front-core (cf. the
 * DepositAddressService it replaces on the owner path).
 */

import type { Address, Hex } from "viem"

const DEFAULT_TIMEOUT_MS = 15_000

export interface StealthAddressRegistrationRequest {
  tag: string
  /** The client-allocated ODD nonce. */
  addressNonce: bigint
  depositAddress: Address
  /** Pinned to the gateway's rollup (exact format), bound into the signature. */
  rollupId: string
  /** Unix timestamp (seconds) that was signed. */
  timestamp: number
  /** 65-byte r||s||v signature over the registration message. */
  signature: Hex
}

export interface StealthAddressRegistrationResult {
  depositAddress: Address
  /** Persisted row status — "pending" once watched. */
  status: string
}

/**
 * The distinct error codes the gateway's `POST /register-address` can return, so
 * a caller can route the failure (re-enroll, fix rollup config, retry) instead of
 * parsing the message. Mirrors the gateway's `ErrorCode` union in
 * `routes/registerAddress.ts` — keep the two in lockstep.
 */
export type RegistrationErrorCode =
  | "EVEN_NONCE"
  | "STALE_TIMESTAMP"
  | "ROLLUP_MISMATCH"
  | "TAG_NOT_FOUND"
  | "MISSING_STEALTH_KEYS"
  | "INVALID_SIGNATURE"
  | "ADDRESS_MISMATCH"

/**
 * A non-2xx response from the gateway. `code` is the gateway's distinct error
 * code (see {@link RegistrationErrorCode}); undefined for transport-shaped
 * failures and for schema-validation rejections (which return no `code`).
 */
export class StealthAddressRegistrationError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: RegistrationErrorCode,
  ) {
    super(message)
    this.name = "StealthAddressRegistrationError"
  }
}

export class StealthAddressRegistrationService {
  constructor(
    private readonly gatewayUrl: string,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  /**
   * Register a derived address. Resolves with the watched status on 2xx; throws
   * {@link AddressRegistrationError} on a 4xx/5xx (with the gateway `code`), or a
   * generic error on network/timeout failure (retriable — the caller re-registers
   * the SAME cached address; never reallocates).
   */
  async register(
    req: StealthAddressRegistrationRequest,
  ): Promise<StealthAddressRegistrationResult> {
    const url = `${this.gatewayUrl}/register-address`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tag: req.tag,
          // Decimal string — matches the signed preimage and avoids JSON
          // number-precision loss.
          addressNonce: req.addressNonce.toString(),
          depositAddress: req.depositAddress,
          rollupId: req.rollupId,
          timestamp: req.timestamp,
          signature: req.signature,
        }),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
      throw new StealthAddressRegistrationError(
        body.error ?? `register-address failed (${res.status})`,
        res.status,
        body.code as RegistrationErrorCode | undefined,
      )
    }

    const data = (await res.json()) as { depositAddress?: Address; status?: string }
    if (!data.depositAddress) {
      throw new StealthAddressRegistrationError("gateway returned no depositAddress", res.status)
    }
    return { depositAddress: data.depositAddress, status: data.status ?? "pending" }
  }
}
