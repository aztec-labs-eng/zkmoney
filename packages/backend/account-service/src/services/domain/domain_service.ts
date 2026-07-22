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
   * `nowSeconds` sources the NameClaim deadline. On the a1 gasless path it MUST be L1 block time:
   * the paymaster caps each sponsorship grant against this deadline using block time too, and a
   * chain clock ahead of service wall time (local Aztec sandbox warps Anvil time forward) would
   * otherwise make every wall-clock deadline too short for a grant — a permanent sponsor 409 /
   * domain-refresh loop. The standalone a2 path has no L1 client and falls back to wall time.
   */
  constructor(
    private readonly config: DomainConfig,
    private readonly signer: OperatorSigner,
    private readonly claims: PgClaimStore,
    private readonly nowSeconds: () => Promise<number> = async () => Math.floor(Date.now() / 1000),
  ) {}

  get registry(): Address {
    return this.config.registry
  }

  get chainId(): bigint {
    return this.config.chainId
  }

  get domainOwner(): Address {
    return this.signer.address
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
        refreshThresholdSeconds: this.config.refreshThresholdSeconds,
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
    if (reservation.kind === "conflict") {
      throw new HttpError(409, "name already reserved for a different address")
    }
    if (reservation.kind === "inflight") {
      throw new HttpError(409, "a NameClaim for this device/name is already in flight")
    }
    if (reservation.kind === "exhausted") {
      throw new HttpError(429, "too many NameClaim attempts for this device/name")
    }

    // reservation.kind === "reserved": sign under the held reservation, then finalize.
    const typedData = buildNameClaimTypedData({
      chainId: this.config.chainId,
      registry: this.config.registry,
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
      throw new HttpError(409, "reservation superseded, please retry")
    }

    return {
      signature,
      nonce: reservation.nonce.toString(),
      deadline: reservation.deadline.toString(),
    }
  }
}
