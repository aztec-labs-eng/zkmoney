/**
 * DomainService — signs the EIP-712 `NameClaim` that authorizes an L1 account
 * to claim a Registry name (plan §3.3 / §4.6). The single most sensitive
 * signature this service produces; every sign is mediated by the durable
 * two-phase claim ledger so retries/crashes can't mint a second live grant or
 * strand a device behind a dead authorization.
 *
 * Standalone (a2): depends only on the Registry address, the domainOwner
 * signer, and oxide's `buildNameClaimTypedData` — no bundler/paymaster.
 */

import { randomBytes } from "crypto"
import { buildNameClaimTypedData } from "@oxide/l1-contracts"
import type { Address, Hex } from "viem"

import { HttpError } from "../../httpError.js"
import type { OperatorSigner } from "../../signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../../stores/PgClaimStore.js"
import type { DomainConfig } from "./config.js"

// A chain-read blip clears in a block or two, so the client should come straight back.
const RETRY_AFTER_CLOCK_SEC = 15
// A last-good chain read younger than this still anchors the deadline; L1 blocks land ~12s apart.
const CLOCK_STALENESS_WINDOW_MS = 60_000

export interface SignNameInput {
  keyId: string
  nameHash: Hex
  userAddress: Address
}

export interface SignNameOutput {
  signature: Hex
  nonce: string
  deadline: string
}

export class DomainService {
  /**
   * `chainNow` supplies the clock the deadline is signed against. The Registry
   * enforces `block.timestamp`, so when an L1 RPC is configured the chain's
   * clock is the correct one — local aztec networks warp anvil time far ahead
   * of wall clock, and wall-clock deadlines there expire at birth. Deployments
   * that configure no L1 RPC at all sign against wall time, which matches
   * chain time on real networks.
   */
  constructor(
    private readonly config: DomainConfig,
    private readonly signer: OperatorSigner,
    private readonly claims: PgClaimStore,
    private readonly chainNow?: () => Promise<number>,
  ) {}

  private lastChainRead: { chainSeconds: number; atMs: number } | null = null

  /**
   * Refusing beats falling back to wall time here. A claim signed off the wrong clock is not
   * degraded, it is unusable: the sponsor clamps every grant against this deadline in block time,
   * so a chain running ahead makes the fresh claim too short to sponsor, and the client re-claims
   * against the same failure. A recent chain read still anchors the deadline through an RPC blip
   * (projected forward on the wall clock); past the staleness window the refusal is a 503 that
   * consumes no attempt.
   */
  private async nowSeconds(): Promise<number> {
    if (!this.chainNow) return Math.floor(Date.now() / 1000)
    try {
      const chainSeconds = await this.chainNow()
      this.lastChainRead = { chainSeconds, atMs: Date.now() }
      return chainSeconds
    } catch {
      const last = this.lastChainRead
      if (last && Date.now() - last.atMs <= CLOCK_STALENESS_WINDOW_MS) {
        return last.chainSeconds + Math.floor((Date.now() - last.atMs) / 1000)
      }
      throw new HttpError(503, "L1 clock unreadable — cannot sign a NameClaim deadline", {
        retryAfterSec: RETRY_AFTER_CLOCK_SEC,
      })
    }
  }

  get registry(): Address {
    return this.config.registry
  }

  get chainId(): bigint {
    return this.config.chainId
  }

  get domainOwner(): Address {
    return this.signer.address
  }

  /** Uncompressed key behind `domainOwner` — ClaimFPC pins it to verify NameClaims in-circuit. */
  get domainOwnerPubKey(): Hex {
    return this.signer.publicKey
  }

  async signName(input: SignNameInput): Promise<SignNameOutput> {
    const nowSeconds = await this.nowSeconds()
    const freshNonce = BigInt(`0x${randomBytes(32).toString("hex")}`)

    // Only the store calls are wrapped for 503; the HttpErrors below are thrown
    // outside the try, so a 409/429 can never be rewritten to 503.
    let reservation: ReserveResult
    try {
      reservation = await this.claims.reserve({
        keyId: input.keyId,
        nameHash: input.nameHash,
        userAddress: input.userAddress,
        freshNonce,
        nowSeconds,
        validityWindowSeconds: this.config.validityWindowSeconds,
        leaseSeconds: this.config.reservationLeaseSeconds,
        maxAttempts: this.config.maxClaimAttempts,
      })
    } catch {
      throw new HttpError(503, "claim ledger unavailable")
    }

    if (reservation.kind === "issued") {
      return {
        signature: reservation.signature,
        nonce: reservation.nonce.toString(),
        deadline: reservation.deadline.toString(),
      }
    }
    // The three 409 classes carry machine-readable reasons: all are wait-and-retry states on the
    // caller's own device+name, and without the reason a client can only render "may be taken".
    if (reservation.kind === "conflict") {
      throw new HttpError(409, "a still-live NameClaim binds this device/name to another address", {
        details: { reason: "claim_conflict" },
      })
    }
    if (reservation.kind === "inflight") {
      throw new HttpError(409, "a NameClaim for this device/name is already in flight", {
        details: { reason: "claim_inflight" },
      })
    }
    if (reservation.kind === "exhausted") {
      // The reason distinguishes this from the route limiter's 429: only THIS class may
      // terminal-fail a client-side registration; a rate-limit 429 must only back off.
      throw new HttpError(429, "too many NameClaim attempts for this device/name", {
        details: { reason: "claim_attempts_exhausted" },
      })
    }

    // reservation.kind === "reserved": sign under the held reservation, then finalize.
    const typedData = buildNameClaimTypedData({
      chainId: this.config.chainId,
      accountRegistry: this.config.registry,
      nameHash: input.nameHash,
      userAddress: input.userAddress,
      nonce: reservation.nonce,
      deadline: reservation.deadline,
    })
    const signature = await this.signer.signTypedData(typedData)

    let finalizeResult
    try {
      finalizeResult = await this.claims.finalize(
        input.keyId,
        input.nameHash,
        reservation.nonce,
        reservation.deadline,
        signature,
      )
    } catch {
      throw new HttpError(503, "claim ledger unavailable")
    }
    if (finalizeResult.kind === "superseded") {
      throw new HttpError(409, "reservation superseded, please retry", {
        details: { reason: "claim_superseded" },
      })
    }

    return {
      signature,
      nonce: reservation.nonce.toString(),
      deadline: reservation.deadline.toString(),
    }
  }
}
