/**
 * OwnerStealthAddressFlow — the owner-path orchestrator that replaces the
 * synchronous `GET /deposit-address/:tag` round-trip.
 *
 * Composes the local allocator with the registration HTTP client
 * into the two steps the UI needs:
 *
 *   1. `allocate(tag, keys)` — derive the next fresh odd address locally (ONCE).
 *   2. `register(tag, allocated)` — sign + POST it; resolves only on a 2xx ack.
 *
 * The split is deliberate. The address is allocated once and cached by the
 * caller; `register` is retried with the SAME cached pair (deterministic — never
 * reallocate) so a transient failure can't show address A then fund-vs-watch a
 * different one. The reveal gate is the resolution of `register`: the UI enables
 * QR / copy / share only when it resolves, and blocks on any throw — so a
 * never-acked address is never revealed (the stranded-funds guard).
 *
 * Signing is injected: the spending private key lives in the platform layer
 * (mobile secure storage), so the caller passes a signer that binds the message
 * with it. front-core never touches the private key.
 */

import type { Hex } from "viem"

import {
  StealthAddressAllocator,
  type AllocatedStealthAddress,
  type StealthUserKeys,
} from "./StealthAddressAllocator.js"
import {
  StealthAddressRegistrationService,
  type StealthAddressRegistrationResult,
} from "./StealthAddressRegistrationService.js"

/** The message fields a signer binds (mirrors the gateway/mobile schema). */
export interface StealthAddressRegistrationSignable {
  tag: string
  addressNonce: bigint
  depositAddress: string
  rollupId: string
  timestamp: number
}

/** Signs the registration message with the user's spending key. Async-friendly
 *  (mobile secure key access may be async). */
export type StealthAddressRegistrationSigner = (
  message: StealthAddressRegistrationSignable,
) => Promise<Hex> | Hex

export class OwnerStealthAddressFlow {
  private readonly allocator: StealthAddressAllocator
  private readonly registration: StealthAddressRegistrationService
  private readonly rollupId: string
  private readonly sign: StealthAddressRegistrationSigner
  private readonly now: () => number

  constructor(deps: {
    allocator: StealthAddressAllocator
    registration: StealthAddressRegistrationService
    /** Pinned to the gateway's rollup (exact format); bound into the signature. */
    rollupId: string
    sign: StealthAddressRegistrationSigner
    /** Injectable clock (unix seconds). Defaults to the system clock. */
    now?: () => number
  }) {
    this.allocator = deps.allocator
    this.registration = deps.registration
    this.rollupId = deps.rollupId
    this.sign = deps.sign
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000))
  }

  /** Allocate the next fresh odd address locally. Call ONCE; cache the result and
   *  feed it to `register` (including on retry). */
  allocate(tag: string, userKeys: StealthUserKeys): Promise<AllocatedStealthAddress> {
    return this.allocator.allocate(tag, userKeys)
  }

  /**
   * Sign + register a previously-allocated address. Resolves with the watched
   * status only on a 2xx ack (→ the UI may reveal). Throws on any failure (→ the
   * UI blocks and may retry with the SAME `allocated`). Each call re-signs with a
   * fresh timestamp so a retry is never rejected as stale; the gateway persists
   * idempotently, so re-registering an already-watched address still 2xx's.
   */
  async register(
    tag: string,
    allocated: AllocatedStealthAddress,
  ): Promise<StealthAddressRegistrationResult> {
    const timestamp = this.now()
    const message: StealthAddressRegistrationSignable = {
      tag,
      addressNonce: allocated.nonce,
      depositAddress: allocated.derivation.depositAddress,
      rollupId: this.rollupId,
      timestamp,
    }

    const signature = await this.sign(message)

    return this.registration.register({
      tag,
      addressNonce: allocated.nonce,
      depositAddress: allocated.derivation.depositAddress,
      rollupId: this.rollupId,
      timestamp,
      signature,
    })
  }
}
