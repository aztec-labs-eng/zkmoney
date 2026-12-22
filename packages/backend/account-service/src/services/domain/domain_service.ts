import { createHash, randomBytes } from "crypto"
import type {
  DrawnNameResponse,
  NameClaimResponse,
  NameReservationResponse,
} from "@obsidion/core/types"
import { buildNameClaimTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import { safeErrorDetail } from "@obsidion/service-runtime/logging"
import type { Address, Hex } from "viem"

import { composeWireNameHash } from "../../db/seed/wireNameHash.js"
import { HttpError } from "../../httpError.js"
import type { OperatorSigner } from "../../signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../../stores/PgClaimStore.js"
import type { PgGoldenTicketStore } from "../../stores/PgGoldenTicketStore.js"
import {
  NameRegisteredError,
  TicketBoundError,
  type AvailabilityResult,
  type GrantKind,
  type IssuedHold,
  type PgNamePolicyStore,
  type ReservationOutcome,
  type TermsGrant,
  type TermsSchedule,
  type TicketBinding,
} from "../../stores/PgNamePolicyStore.js"
import type { DomainConfig } from "./config.js"
import { randomDrawnTag } from "./drawnNames.js"
import { buildSignedTermsTypedData } from "./registrationTerms.js"

const RETRY_AFTER_CLOCK_SEC = 15
const CLOCK_STALENESS_WINDOW_MS = 60_000
const PROBE_CLOCK_FRESH_MS = 5_000
const DRAWN_GRANT_TTL_SECONDS = 86_400
const DRAW_ATTEMPTS = 8

export interface SignNameInput {
  keyId: string
  nameHash: Hex
  userAddress: Address
  credentialSubject?: Address
  grantToken?: string
}

export class DomainService {
  constructor(
    private readonly config: DomainConfig,
    private readonly signer: OperatorSigner,
    private readonly claims: PgClaimStore,
    private readonly policy: PgNamePolicyStore,
    private readonly chainNow?: () => Promise<number>,
    private readonly tickets?: Pick<PgGoldenTicketStore, "ticketsFor">,
    private readonly termsConsumed?: (nonce: bigint) => Promise<boolean>,
    private readonly nameRegistered?: (nameHash: Hex) => Promise<boolean>,
  ) {}

  private lastChainRead: { chainSeconds: number; atMs: number } | null = null
  private pendingChainRead: Promise<number> | null = null

  private async nowSeconds(maxAgeMs = 0): Promise<number> {
    if (!this.chainNow) return Math.floor(Date.now() / 1000)
    const fresh = this.lastChainRead
    if (fresh && Date.now() - fresh.atMs < maxAgeMs) {
      return fresh.chainSeconds + Math.floor((Date.now() - fresh.atMs) / 1000)
    }
    try {
      this.pendingChainRead ??= this.chainNow().finally(() => {
        this.pendingChainRead = null
      })
      const chainSeconds = await this.pendingChainRead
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

  predictAccount(bootstrap: Address): Address {
    if (!this.config.accountFactory) {
      throw new HttpError(503, "no account factory is configured — cannot predict an OxideAccount")
    }
    return predictAccountAddressLocally(this.config.accountFactory, bootstrap)
  }

  get domainOwnerPubKey(): Hex {
    return this.signer.publicKey
  }

  get earnedSchedule(): TermsSchedule {
    return { fee: this.config.earnedFee, minDeposit: this.config.earnedMin }
  }

  get ticketSchedule(): TermsSchedule {
    return { fee: this.config.ticketFee, minDeposit: this.config.ticketMin }
  }

  async checkAvailability(
    nameHash: Hex,
    grantToken?: string,
    bootstrap?: string,
  ): Promise<AvailabilityResult> {
    const nowSeconds = await this.nowSeconds(PROBE_CLOCK_FRESH_MS)
    const tokenHash = grantToken
      ? createHash("sha256").update(grantToken, "utf8").digest()
      : undefined
    let result: AvailabilityResult
    try {
      result = await this.policy.checkAvailability(
        nameHash,
        nowSeconds,
        tokenHash,
        bootstrap ? `bootstrap-key:${bootstrap.toLowerCase()}` : undefined,
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    if (result.status !== "available" || !this.nameRegistered) return result
    let registered: boolean
    try {
      registered = await this.nameRegistered(nameHash)
    } catch {
      throw new HttpError(503, "name registry unavailable", {
        retryAfterSec: RETRY_AFTER_CLOCK_SEC,
      })
    }
    return registered ? { ...result, status: "reserved" } : result
  }

  async claimedNames(keyId: string): Promise<Hex[]> {
    try {
      return await this.claims.nameHashesFor(keyId)
    } catch {
      throw new HttpError(503, "claim ledger unavailable")
    }
  }

  async issuedHolds(keyId: string): Promise<NameReservationResponse["issued"]> {
    const nowSeconds = await this.nowSeconds()
    let holds: IssuedHold[]
    try {
      holds = await this.policy.issuedHoldsFor(keyId, nowSeconds)
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    return holds.map(({ nameHash, deadline }) => ({
      nameHash,
      hold: { deadline: deadline.toString() },
    }))
  }

  async drawName(ensDomain: string): Promise<DrawnNameResponse> {
    const pinned = this.config.ensDomain
    if (pinned && pinned !== ensDomain) {
      throw new HttpError(403, "ensDomain is not this deployment's wire domain", {
        details: { reason: "domain_mismatch" },
      })
    }
    const registryUnavailable = new HttpError(503, "name registry unavailable", {
      retryAfterSec: RETRY_AFTER_CLOCK_SEC,
    })
    const nameRegistered = this.nameRegistered
    if (!nameRegistered) throw registryUnavailable
    const nowSeconds = await this.nowSeconds(PROBE_CLOCK_FRESH_MS)
    const expiresAt = new Date(Date.now() + DRAWN_GRANT_TTL_SECONDS * 1000)
    for (let attempt = 0; attempt < DRAW_ATTEMPTS; attempt++) {
      const tag = randomDrawnTag()
      const nameHash = composeWireNameHash(tag, ensDomain)
      const grantToken = randomBytes(24).toString("base64url")
      const tokenHash = createHash("sha256").update(grantToken, "utf8").digest()
      let open: AvailabilityResult
      try {
        open = await this.policy.checkAvailability(nameHash, nowSeconds)
      } catch {
        throw new HttpError(503, "name policy store unavailable")
      }
      if (open.status !== "available") continue
      try {
        if (await nameRegistered(nameHash)) continue
      } catch {
        throw registryUnavailable
      }
      let minted: boolean
      try {
        minted = await this.policy.mintDrawnGrant(tokenHash, nameHash, expiresAt, nowSeconds)
      } catch {
        throw new HttpError(503, "name policy store unavailable")
      }
      if (minted) {
        return {
          tag,
          nameHash,
          grantToken,
          expiresAt: Math.floor(expiresAt.getTime() / 1000),
        }
      }
    }
    throw new HttpError(503, "no free name could be drawn", {
      retryAfterSec: RETRY_AFTER_CLOCK_SEC,
    })
  }

  async assertGrantable(nameHash: Hex): Promise<void> {
    const nameRegistered = this.nameRegistered
    const registryUnavailable = new HttpError(503, "name registry unavailable", {
      retryAfterSec: RETRY_AFTER_CLOCK_SEC,
    })
    if (!nameRegistered) throw registryUnavailable
    const taken = new HttpError(409, "this name is not available", {
      details: { reason: "name_reserved" },
    })
    let open: AvailabilityResult
    try {
      open = await this.policy.checkAvailability(
        nameHash,
        await this.nowSeconds(PROBE_CLOCK_FRESH_MS),
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    if (open.status !== "available") throw taken
    let registered: boolean
    try {
      registered = await nameRegistered(nameHash)
    } catch {
      throw registryUnavailable
    }
    if (registered) throw taken
  }

  private nullifierBytes(n: bigint): Buffer {
    return Buffer.from(n.toString(16).padStart(64, "0"), "hex")
  }

  async mintEarnedGrant(
    nameHash: Hex,
    earnedBy: bigint,
  ): Promise<{ grantToken: string; expiresAt: number }> {
    await this.assertGrantable(nameHash)
    const nowSeconds = await this.nowSeconds(PROBE_CLOCK_FRESH_MS)
    const expiresAt = new Date(Date.now() + DRAWN_GRANT_TTL_SECONDS * 1000)
    const grantToken = randomBytes(24).toString("base64url")
    const tokenHash = createHash("sha256").update(grantToken, "utf8").digest()
    let minted: boolean
    try {
      minted = await this.policy.mintDrawnGrant(
        tokenHash,
        nameHash,
        expiresAt,
        nowSeconds,
        "earned",
        this.nullifierBytes(earnedBy),
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    if (!minted) {
      throw new HttpError(409, "this name is not available", {
        details: { reason: "name_reserved" },
      })
    }
    return { grantToken, expiresAt: Math.floor(expiresAt.getTime() / 1000) }
  }

  async holdsEarnedGrant(nameHash: Hex, earnedBy: bigint): Promise<boolean> {
    try {
      return await this.policy.holdsEarnedGrant(nameHash, this.nullifierBytes(earnedBy))
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
  }

  async revokeEarnedGrant(nameHash: Hex, earnedBy: bigint): Promise<boolean> {
    try {
      return await this.policy.revokeEarnedGrant(nameHash, this.nullifierBytes(earnedBy))
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
  }

  async signName(input: SignNameInput): Promise<NameClaimResponse> {
    const nowSeconds = await this.nowSeconds()
    const registered = await this.nameRegistered?.(input.nameHash).catch(() => undefined)
    if (registered === undefined) {
      throw new HttpError(503, "name registry unavailable", {
        retryAfterSec: RETRY_AFTER_CLOCK_SEC,
      })
    }
    if (registered) {
      throw new HttpError(409, "this name is registered on chain", {
        details: { reason: "name_registered" },
      })
    }

    let allowBlocked = false
    let drawn = false
    if (input.grantToken) {
      const tokenHash = createHash("sha256").update(input.grantToken, "utf8").digest()
      let kind: GrantKind | undefined
      try {
        kind = await this.policy.claimNameGrant(tokenHash, input.nameHash, input.keyId)
      } catch {
        throw new HttpError(503, "name policy store unavailable")
      }
      allowBlocked = kind === "operator"
      drawn = kind === "drawn" || kind === "earned"
    } else {
      try {
        drawn = await this.policy.drawnGrantSpentBy(input.nameHash, input.keyId)
      } catch {
        throw new HttpError(503, "name policy store unavailable")
      }
    }

    let availability: ReservationOutcome
    try {
      availability = await this.policy.checkAndReserve(
        input.nameHash,
        input.keyId,
        BigInt(nowSeconds + this.config.reservationHoldSeconds),
        nowSeconds,
        allowBlocked,
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    if (availability.kind === "blocked") {
      throw new HttpError(403, "this name is not available", {
        details: { reason: "name_blocked" },
      })
    }
    if (availability.kind === "held-by-other") {
      throw new HttpError(409, "this name is reserved by another user", {
        details: { reason: "name_reserved" },
      })
    }

    const earned = !drawn && (await this.earnedReducedTerms(input.credentialSubject))
    let ticket: TicketBinding | undefined
    if (earned) {
      this.assertOwnerIsSubject(input.userAddress, input.credentialSubject!)
      ticket = await this.selectTicket(input.credentialSubject!, input.nameHash, input.userAddress)
      if (ticket && this.config.registrationController && this.config.earnedTagMax > 0) {
        this.assertRegistrable(this.ticketSchedule)
      }
    }

    const freshNonce = BigInt(`0x${randomBytes(32).toString("hex")}`)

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

    let claim: { signature: Hex; nonce: bigint; deadline: bigint }
    if (reservation.kind === "issued") {
      claim = reservation
    } else if (reservation.kind === "conflict") {
      throw new HttpError(409, "a still-live NameClaim binds this device/name to another address", {
        details: { reason: "claim_conflict" },
      })
    } else if (reservation.kind === "inflight") {
      throw new HttpError(409, "a NameClaim for this device/name is already in flight", {
        details: { reason: "claim_inflight" },
      })
    } else if (reservation.kind === "exhausted") {
      throw new HttpError(429, "too many NameClaim attempts for this device/name", {
        details: { reason: "claim_attempts_exhausted" },
      })
    } else {
      const typedData = buildNameClaimTypedData({
        chainId: this.config.chainId,
        nameRegistry: this.config.registry,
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
      claim = { signature, nonce: reservation.nonce, deadline: reservation.deadline }
    }

    try {
      await this.policy.markIssued(input.nameHash, input.keyId)
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }

    const terms = await this.maybeSignTerms(input.nameHash, input.userAddress, claim.deadline, {
      earned,
      drawn,
      nowSeconds,
      keyId: input.keyId,
      ticket,
    })
    return {
      signature: claim.signature,
      nonce: claim.nonce.toString(),
      deadline: claim.deadline.toString(),
      hold: { deadline: availability.deadline.toString() },
      ...(terms ? { terms } : {}),
    }
  }

  private async earnedReducedTerms(subject: Address | undefined): Promise<boolean> {
    if (!subject) return false
    try {
      return (await this.policy.entitlementFor(subject)) !== undefined
    } catch (err) {
      console.error("[domain] entitlement lookup failed, quoting the standard schedule:", err)
      return false
    }
  }

  private assertOwnerIsSubject(owner: Address, subject: Address): void {
    if (this.predictAccount(subject).toLowerCase() !== owner.toLowerCase()) {
      throw new HttpError(403, "userAddress is not the account of the credential's subject", {
        details: { reason: "owner_subject_mismatch" },
      })
    }
  }

  private assertRegistrable(schedule: TermsSchedule): void {
    if (schedule.fee <= 0n || schedule.fee < this.config.registrationSweepFee) {
      throw new HttpError(503, "the ticket schedule cannot register — fee below the sweep fee", {
        details: { reason: "reduced_schedule_invalid" },
      })
    }
  }

  private async selectTicket(
    subject: Address,
    nameHash: Hex,
    owner: Address,
  ): Promise<TicketBinding | undefined> {
    if (!this.tickets) return undefined
    let tickets
    try {
      tickets = await this.tickets.ticketsFor(subject)
    } catch {
      throw new HttpError(503, "golden ticket store unavailable")
    }
    const name = nameHash.toLowerCase()
    const chosen =
      tickets.find((t) => t.boundNameHash?.toLowerCase() === name) ??
      tickets.find((t) => t.boundNameHash === null) ??
      tickets[0]
    if (!chosen) return undefined
    return { nullifier: chosen.nullifier, userAddress: owner }
  }

  private async maybeSignTerms(
    nameHash: Hex,
    owner: Address,
    deadline: bigint,
    sign: {
      earned: boolean
      drawn: boolean
      nowSeconds: number
      keyId: string
      ticket?: TicketBinding
    },
  ): Promise<NameClaimResponse["terms"]> {
    const termsUnavailable = () =>
      new HttpError(503, "registration terms unavailable", {
        retryAfterSec: RETRY_AFTER_CLOCK_SEC,
      })
    const registrationController = this.config.registrationController
    if (!registrationController) {
      if (sign.drawn) throw termsUnavailable()
      return undefined
    }
    try {
      const freshNonce = BigInt(`0x${randomBytes(32).toString("hex")}`)
      let grant: TermsGrant
      try {
        grant = await this.policy.getOrCreateTerms(
          nameHash,
          freshNonce,
          { fee: this.config.registrationFee, minDeposit: this.config.registrationMin },
          sign.ticket ? this.ticketSchedule : this.earnedSchedule,
          this.config.earnedTagMax,
          sign.earned,
          {
            deadline,
            nowSeconds: sign.nowSeconds,
            keyId: sign.keyId,
            ticket: sign.ticket,
            termsConsumed: this.termsConsumed,
          },
          sign.drawn,
        )
      } catch (err) {
        if (err instanceof TicketBoundError) {
          throw new HttpError(409, "this golden ticket is bound to a live grant for another name", {
            details: { reason: "ticket_bound", boundNameHash: err.nameHash },
          })
        }
        if (err instanceof NameRegisteredError) {
          throw new HttpError(409, "this name's registration terms were already spent on chain", {
            details: { reason: "name_registered" },
          })
        }
        throw err
      }
      if (grant.ticket) {
        this.assertRegistrable(grant)
      } else if (grant.fee < this.config.registrationSweepFee || grant.minDeposit <= 0n) {
        throw new Error(
          "refusing to sign registration terms below the sweep fee or with no opening balance",
        )
      }
      const typedData = buildSignedTermsTypedData({
        chainId: this.config.chainId,
        registrationController,
        nameHash,
        owner,
        fee: grant.fee,
        minDeposit: grant.minDeposit,
        nonce: grant.nonce,
        deadline,
      })
      const signature = await this.signer.signTypedData(typedData)
      return {
        fee: grant.fee.toString(),
        minDeposit: grant.minDeposit.toString(),
        nonce: grant.nonce.toString(),
        deadline: deadline.toString(),
        signature,
        reduced: grant.reduced,
        ticket: grant.ticket ?? false,
      }
    } catch (err) {
      if (err instanceof HttpError) throw err
      if (sign.drawn) {
        console.error("[domain] terms issuance failed for a drawn name:", safeErrorDetail(err))
        throw termsUnavailable()
      }
      console.error(
        "[domain] terms issuance failed, continuing without terms:",
        safeErrorDetail(err),
      )
      return undefined
    }
  }
}
