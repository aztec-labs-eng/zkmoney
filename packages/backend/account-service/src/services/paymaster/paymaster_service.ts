/**
 * PaymasterService — the verifying-paymaster sponsor path (plan §4.3 Tier A,
 * §4.6). A valid sponsorship signature lets anyone burn the paymaster's EntryPoint
 * deposit at gas cost, so every sign is bounded by: the Tier-A op allowlist (what
 * op, at what gas), a durable one-shot ledger (one live grant per device/name),
 * and a per-device signup quota (§4.2 Sybil backstop).
 *
 * `sponsor` is the public userSignup path: ledgered + quota'd, built on the
 * low-level `signSponsorship` allowlist+sign helper (no ledger/quota).
 */

import {
  type Address,
  type Hex,
  type PublicClient,
  encodeAbiParameters,
  keccak256,
  parseAbiParameters,
  size,
  slice,
  zeroAddress,
} from "viem"
import {
  type PackedUserOperation,
  encodeOxidePaymasterData,
  getAccountNonce,
  getPaymasterHash,
  getUser,
  getUserOpHash,
  packPaymasterAndData,
  readUserAddress,
} from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import { GRANT_DEADLINE_MARGIN_SECONDS } from "../../config.js"
import { HttpError } from "../../httpError.js"
import type { OperatorSigner } from "../../signers/OperatorSigner.js"
import type { PgClaimStore } from "../../stores/PgClaimStore.js"
import { opAllowlist } from "../opAllowlist.js"
import type { PaymasterConfig } from "./config.js"

const ZERO_NAME_HASH = `0x${"0".repeat(64)}` as Hex

/** A capped grant shorter than this is useless — refuse and have the client refresh the claim. */
export const GRANT_MIN_WINDOW_SECONDS = 900

/**
 * Per-op R6b: a grant must die before the op's embedded NameClaim deadline (the Registry checks
 * it at execution, where a revert still charges the paymaster). Returns the validity window to
 * grant, or null when the remaining deadline is too short for a usable grant.
 */
export function capGrantWindowSeconds(
  nowSeconds: number,
  windowSeconds: number,
  domainDeadline: bigint | null,
): number | null {
  if (domainDeadline === null) return windowSeconds
  const cap = Number(domainDeadline) - GRANT_DEADLINE_MARGIN_SECONDS - nowSeconds
  if (cap < GRANT_MIN_WINDOW_SECONDS) return null
  return Math.min(windowSeconds, cap)
}

export interface SponsorInput {
  keyId: string
  userOp: PackedUserOperation
}

export interface SponsorOutput {
  userOp: PackedUserOperation
  userOpHash: Hex
  validUntil: string
  validAfter: string
}

/**
 * A stable fingerprint over the client-controlled unsigned op fields — the ledger
 * replay key AND the App-Attest pre-sign preimage basis. Excludes the server-set
 * paymasterAndData + the account signature, so it is identical on the first
 * request and a replay (the final getUserOpHash isn't known pre-sign).
 */
export function sponsorRequestFingerprint(op: PackedUserOperation): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, uint256, bytes, bytes, bytes32, uint256, bytes32"), [
      op.sender,
      op.nonce,
      op.initCode,
      op.callData,
      op.accountGasLimits,
      op.preVerificationGas,
      op.gasFees,
    ]),
  )
}

export class PaymasterService {
  constructor(
    private readonly config: PaymasterConfig,
    private readonly signer: OperatorSigner,
    private readonly claims: PgClaimStore,
    private readonly publicClient: PublicClient,
  ) {}

  get paymaster(): Address {
    return this.config.paymaster
  }

  /**
   * Allowlist + server paymaster stub + sign, with NO ledger/quota. The atom the
   * public ledgered sponsor builds on. Throws a 400 HttpError if the op is not an
   * allowlisted userSignup.
   */
  async signSponsorship(
    userOp: PackedUserOperation,
    validUntil: bigint,
  ): Promise<{ userOp: PackedUserOperation; userOpHash: Hex; nameHash: Hex | null }> {
    const validAfter = 0n
    // Build the server-controlled paymaster stub FIRST: the gas is ours, not the
    // caller's. The allowlist then validates target/selector/value/gas over it.
    const stubData = packPaymasterAndData(
      this.config.paymaster,
      this.config.verificationGasLimit,
      this.config.postOpGasLimit,
      encodeOxidePaymasterData(validUntil, validAfter),
    )
    const stubOp: PackedUserOperation = { ...userOp, paymasterAndData: stubData, signature: "0x" }

    const allow = opAllowlist(stubOp, {
      registry: this.config.registry,
      paymaster: this.config.paymaster,
      factory: this.config.factory,
      gasCaps: this.config.gasCaps,
      paymasterVerificationGasLimit: this.config.verificationGasLimit,
      paymasterPostOpGasLimit: this.config.postOpGasLimit,
    })
    if (!allow.ok) throw new HttpError(400, `op not allowlisted: ${allow.reason}`)

    const hash = await getPaymasterHash(this.publicClient, this.config.paymaster, stubOp, validUntil, validAfter)
    const sponsorSig = await this.signer.signMessage(hash)
    const finalData = packPaymasterAndData(
      this.config.paymaster,
      this.config.verificationGasLimit,
      this.config.postOpGasLimit,
      encodeOxidePaymasterData(validUntil, validAfter, sponsorSig),
    )
    const finalOp: PackedUserOperation = { ...userOp, paymasterAndData: finalData, signature: "0x" }
    const userOpHash = await getUserOpHash(this.publicClient, ENTRYPOINT, finalOp)
    return { userOp: finalOp, userOpHash, nameHash: allow.nameHash }
  }

  /**
   * Public userSignup sponsor: reserve (quota + one-shot) → sign → finalize. An
   * in-window repeat of the same request replays the stored grant; a different op
   * for the same name while that grant is live is refused (409), never re-signed.
   */
  async sponsor(input: SponsorInput): Promise<SponsorOutput> {
    const { keyId, userOp } = input
    if (size(userOp.paymasterAndData) !== 0) {
      throw new HttpError(400, "submit an empty paymasterAndData — the server sets the paymaster gas")
    }

    // Validate the op + extract the name_hash before touching the ledger.
    const probe = opAllowlist(this.paymasterStub(userOp), {
      registry: this.config.registry,
      paymaster: this.config.paymaster,
      factory: this.config.factory,
      gasCaps: this.config.gasCaps,
      paymasterVerificationGasLimit: this.config.verificationGasLimit,
      paymasterPostOpGasLimit: this.config.postOpGasLimit,
    })
    if (!probe.ok) throw new HttpError(400, `op not allowlisted: ${probe.reason}`)

    // Update ops (updateUserL2Address — no name claim, so `nameHash` is null) skip
    // the signup ledger/quota/empty-record gate entirely: the account already holds
    // a record and there is no name to reserve. Sign through the no-ledger atom.
    // No ledger means no replay exemption — the floor applies directly.
    if (probe.nameHash === null) {
      this.assertGasFeesMeetFloor(userOp)
      const validUntil = BigInt(await this.chainNowSeconds()) + BigInt(this.config.validityWindowSeconds)
      const signed = await this.signSponsorship(userOp, validUntil)
      return this.output(signed.userOp, signed.userOpHash, validUntil)
    }
    const nameHash = probe.nameHash as Hex

    // A sender that already holds a user record can never complete userSignup — the
    // Registry reverts UserAlreadyExists — so sponsoring it would only burn paymaster
    // deposit on a doomed op. Reject before reserving or signing.
    const existing = await getUser(this.publicClient, this.config.registry, userOp.sender)
    if (existing.nameHash !== ZERO_NAME_HASH) {
      throw new HttpError(400, "sender account already holds a registry user record")
    }

    const fingerprint = sponsorRequestFingerprint(userOp)
    const nowSeconds = await this.chainNowSeconds()

    // The fee floor gates only NEW grants. An exact replay of a live grant is exempt — the
    // fingerprint commits to gasFees, so a raised floor would otherwise 409-wedge an in-flight
    // registration against its own grant until expiry. The read-only peek keeps the check ahead
    // of reserve (a post-reserve reject would strand a leased row for the lease window).
    const live = await this.claims.getLiveSponsorship(keyId, nameHash, nowSeconds)
    const wouldReplay =
      live?.fingerprint != null && live.fingerprint.toLowerCase() === fingerprint.toLowerCase()
    if (!wouldReplay) this.assertGasFeesMeetFloor(userOp)

    // Consumed-nonce proof: EntryPoint nonces advance only in mined ops, so a live grant whose
    // op nonce is below the account's current nonce (a mined-but-execution-failed signup) can
    // never validate again — a mismatching fingerprint may then reissue instead of wedging on
    // conflict for the rest of the window. The proven nonce is re-checked against the row inside
    // the locked reserve, so a concurrent reissue between this peek and the reserve can't let a
    // stale proof mint a second live grant.
    let provenConsumedOpNonce: bigint | undefined
    if (live && !wouldReplay && live.opNonce !== null) {
      const accountNonce = await getAccountNonce(this.publicClient, ENTRYPOINT, userOp.sender)
      if (live.opNonce < accountNonce) provenConsumedOpNonce = live.opNonce
    }

    // Per-op R6b cap. A replay never mints a grant, so the cap applies only to fresh issuance;
    // every live grant already satisfied it at its own issuance.
    const effectiveWindowSeconds = capGrantWindowSeconds(
      nowSeconds,
      this.config.validityWindowSeconds,
      probe.domainDeadline,
    )
    if (!wouldReplay && effectiveWindowSeconds === null) {
      throw new HttpError(
        409,
        "the name claim is too close to its deadline for a fresh sponsorship — refresh the domain claim first",
      )
    }

    let reservation
    try {
      reservation = await this.claims.reserveSponsorship({
        keyId,
        nameHash,
        account: userOp.sender,
        userOpHash: fingerprint,
        nowSeconds,
        validityWindowSeconds: effectiveWindowSeconds ?? this.config.validityWindowSeconds,
        leaseSeconds: this.config.reservationLeaseSeconds,
        maxAttempts: this.config.maxClaimAttempts,
        quotaPerDevice: this.config.signupQuotaPerDevice,
        provenConsumedOpNonce,
      })
    } catch {
      throw new HttpError(503, "sponsorship ledger unavailable")
    }

    if (reservation.kind === "issued") {
      // Replay the stored grant verbatim (same request fingerprint).
      const finalOp: PackedUserOperation = { ...userOp, paymasterAndData: reservation.paymasterAndData }
      const userOpHash = await getUserOpHash(this.publicClient, ENTRYPOINT, finalOp)
      return this.output(finalOp, userOpHash, reservation.validUntil)
    }
    if (reservation.kind === "conflict")
      throw new HttpError(409, "a live sponsorship already exists for this name; resubmit the exact same op or wait for it to expire")
    if (reservation.kind === "inflight") throw new HttpError(409, "a sponsorship for this device/name is in flight")
    if (reservation.kind === "exhausted") throw new HttpError(429, "too many sponsorship attempts for this device/name")
    if (reservation.kind === "quota_exceeded") throw new HttpError(429, "per-device signup quota exceeded")

    // reservation.kind === "reserved": never sign for a name already claimed on-chain.
    const claimant = await readUserAddress(this.publicClient, this.config.registry, nameHash)
    if (claimant !== zeroAddress) throw new HttpError(409, "name already registered")

    const signed = await this.signSponsorship(userOp, reservation.validUntil)

    let finalizeResult
    try {
      finalizeResult = await this.claims.finalizeSponsorship(
        keyId,
        nameHash,
        reservation.validUntil,
        signed.userOp.paymasterAndData,
        fingerprint,
        userOp.nonce,
      )
    } catch {
      throw new HttpError(503, "sponsorship ledger unavailable")
    }
    if (finalizeResult.kind === "superseded") throw new HttpError(409, "reservation superseded, please retry")

    return this.output(signed.userOp, signed.userOpHash, reservation.validUntil)
  }

  /**
   * The sponsored cost is reimbursed at the op's OWN gasFees rates, so a below-floor op shifts
   * the bundler's real L1 fee onto the operator EOA instead of the paymaster deposit. Reject
   * with the required values; the client rebuilds and re-signs (k1, popup-free).
   */
  private assertGasFeesMeetFloor(userOp: PackedUserOperation): void {
    const maxPriorityFeePerGas = BigInt(slice(userOp.gasFees, 0, 16))
    const maxFeePerGas = BigInt(slice(userOp.gasFees, 16, 32))
    const { userOpTipFloorWei, userOpMaxFeeFloorWei } = this.config.feeFloors
    if (maxPriorityFeePerGas < userOpTipFloorWei || maxFeePerGas < userOpMaxFeeFloorWei) {
      throw new HttpError(400, "userOp gasFees below the sponsored fee floor — rebuild with the required values", {
        details: {
          requiredMaxFeePerGas: userOpMaxFeeFloorWei.toString(),
          requiredMaxPriorityFeePerGas: userOpTipFloorWei.toString(),
        },
      })
    }
  }

  /** The server paymaster stub used for the pre-reserve allowlist probe. */
  private paymasterStub(userOp: PackedUserOperation): PackedUserOperation {
    const stubData = packPaymasterAndData(
      this.config.paymaster,
      this.config.verificationGasLimit,
      this.config.postOpGasLimit,
      encodeOxidePaymasterData(0n, 0n),
    )
    return { ...userOp, paymasterAndData: stubData, signature: "0x" }
  }

  private output(userOp: PackedUserOperation, userOpHash: Hex, validUntil: bigint): SponsorOutput {
    return { userOp, userOpHash, validUntil: validUntil.toString(), validAfter: "0" }
  }

  private async chainNowSeconds(): Promise<number> {
    const block = await this.publicClient.getBlock({ blockTag: "latest" })
    const timestamp = Number(block.timestamp)
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw new HttpError(503, "could not read L1 block timestamp")
    }
    return timestamp
  }
}
