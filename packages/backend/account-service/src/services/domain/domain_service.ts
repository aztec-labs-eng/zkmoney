/**
 * DomainService — signs the EIP-712 `NameClaim` that authorizes an L1 account to claim a Registry
 * name, plus the operator-signed registration terms issued beside it. The single most sensitive
 * signature this service produces; every sign is mediated by the durable two-phase claim ledger so
 * retries/crashes can't mint a second live grant or strand a device behind a dead authorization.
 *
 * Every claim is gated by the name-policy store: blocked names are refused outright, and a
 * name already reserved by a different subject is refused until its reservation lapses
 * Depends only on the Registry address, the domainOwner signer, and
 * oxide's `buildNameClaimTypedData`.
 */

import { createHash, randomBytes } from "crypto"
import type {
  DrawnNameResponse,
  NameClaimResponse,
  NameReservationResponse,
} from "@obsidion/core/types"
import { buildNameClaimTypedData } from "@obsidion/l1-contracts/name_registry.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import { safeErrorDetail } from "@obsidion/service-runtime/logging"
import type { PoolClient } from "pg"
import type { Address, Hex } from "viem"

import { composeWireNameHash } from "../../db/seed/wireNameHash.js"
import { HttpError } from "../../httpError.js"
import type { OperatorSigner } from "../../signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../../stores/PgClaimStore.js"
import type { PgGoldenTicketStore } from "../../stores/PgGoldenTicketStore.js"
import {
  NameHeldError,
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

// A chain-read blip clears in a block or two, so the client should come straight back.
const RETRY_AFTER_CLOCK_SEC = 15
// A last-good chain read younger than this still anchors the deadline; L1 blocks land ~12s apart.
const CLOCK_STALENESS_WINDOW_MS = 60_000
/** The unauthenticated availability probe reuses a chain read this young, so a flood costs one L1 call, not one each. */
const PROBE_CLOCK_FRESH_MS = 5_000
/** How long an unspent draw holds its name. Wall time: the sweep revokes on the database clock. */
const DRAWN_GRANT_TTL_SECONDS = 86_400
/** Names tried per draw before giving up; each miss is a name someone else holds. */
const DRAW_ATTEMPTS = 8

const registryUnavailable = () =>
  new HttpError(503, "name registry unavailable", { retryAfterSec: RETRY_AFTER_CLOCK_SEC })
const nameTaken = () =>
  new HttpError(409, "this name is not available", { details: { reason: "name_reserved" } })

/** A new earned-grant token: the hash the store keeps, and the reply the wallet gets. */
function newEarnedGrant() {
  const expiresAt = new Date(Date.now() + DRAWN_GRANT_TTL_SECONDS * 1000)
  const grantToken = randomBytes(24).toString("base64url")
  return {
    expiresAt,
    tokenHash: createHash("sha256").update(grantToken, "utf8").digest(),
    reply: { grantToken, expiresAt: Math.floor(expiresAt.getTime() / 1000) },
  }
}

export interface SignNameInput {
  keyId: string
  nameHash: Hex
  userAddress: Address
  /** The address the credential gate recovered. Entitlements are read against this, never the
   * caller's self-declared keyId. */
  credentialSubject?: Address
  /** Single-use token. Waives the blocklist for this name only. */
  grantToken?: string
}

export class DomainService {
  /**
   * `chainNow` supplies the clock the deadline is signed against. The Registry
   * enforces `block.timestamp`, so when an L1 RPC is configured the chain's
   * clock is the correct one — local aztec networks warp anvil time far ahead
   * of wall clock, and wall-clock deadlines there expire at birth.
   */
  constructor(
    private readonly config: DomainConfig,
    private readonly signer: OperatorSigner,
    private readonly claims: PgClaimStore,
    private readonly policy: PgNamePolicyStore,
    private readonly chainNow?: () => Promise<number>,
    private readonly tickets?: Pick<PgGoldenTicketStore, "ticketsFor">,
    /** Whether the RegistrationController burned a terms nonce. Absent, a lapsed reduced grant is
     *  never released: the ledger treats a registration it cannot rule out as one that happened. */
    private readonly termsConsumed?: (nonce: bigint) => Promise<boolean>,
    /** Whether the L1 NameRegistry holds a name. Absent, every draw and sign is refused. */
    private readonly nameRegistered?: (nameHash: Hex) => Promise<boolean>,
  ) {}

  private lastChainRead: { chainSeconds: number; atMs: number } | null = null
  private pendingChainRead: Promise<number> | null = null

  /**
   * Refusing beats falling back to wall time here. A claim signed off the wrong clock is not
   * degraded, it is unusable: the sponsor clamps every grant against this deadline in block time,
   * so a chain running ahead makes the fresh claim too short to sponsor, and the client re-claims
   * against the same failure. A recent chain read still anchors the deadline through an RPC blip
   * (projected forward on the wall clock); past the staleness window the refusal is a 503 that
   * consumes no attempt.
   */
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

  /** Uncompressed key behind `domainOwner` — ClaimFPC pins it to verify NameClaims in-circuit. */
  get domainOwnerPubKey(): Hex {
    return this.signer.publicKey
  }

  /** What an earned tag is quoted: the sweep fee plus a positive opening balance. */
  get earnedSchedule(): TermsSchedule {
    return { fee: this.config.earnedFee, minDeposit: this.config.earnedMin }
  }

  /** What a golden ticket buys, published so a ticket holder can size the slice first. */
  get ticketSchedule(): TermsSchedule {
    return { fee: this.config.ticketFee, minDeposit: this.config.ticketMin }
  }

  /**
   * Read-only availability probe for /domain/available. The grant-bearing POST also checks whether
   * the token is active for this name and whether it is already bound. Liveness uses the chain clock.
   * A reservation lapses after its hold while a registered name stays taken, so a name the DB
   * calls available is checked against the Registry and reads `reserved` when it is on chain.
   * Without a Registry reader only the DB answers.
   */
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

  /**
   * The names a verified key has claimed. Sign-in reads it to tell which of a passkey's two keys
   * is the account when neither the Registry nor the campaign knows it yet.
   */
  async claimedNames(keyId: string): Promise<Hex[]> {
    try {
      return await this.claims.nameHashesFor(keyId)
    } catch {
      throw new HttpError(503, "claim ledger unavailable")
    }
  }

  /**
   * The live holds a verified key has with a signed claim, each with the hold's end, read off the
   * hold rather than the claim ledger so the answer lasts the hold's whole life. The campaign
   * records a reservation from this when its own write failed on a /domain/sign 200, so a hold
   * whose sign never completed must not appear, nor a lapsed one: past its deadline the name is
   * anyone's.
   */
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

  /**
   * A random free name for a wallet that has no passkey yet. The service mints the name's grant, so
   * only names it drew are priced as drawn. The wire domain is the caller's, since a deployment may
   * leave it to the app; one the profile pins must match.
   */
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

  /** Refuses (409) a name no earned grant can hold: reserved, held by a grant, or registered. */
  async assertGrantable(nameHash: Hex): Promise<void> {
    if (!this.nameRegistered) throw registryUnavailable()
    let open: AvailabilityResult
    try {
      open = await this.policy.checkAvailability(
        nameHash,
        await this.nowSeconds(PROBE_CLOCK_FRESH_MS),
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    if (open.status !== "available") throw nameTaken()
    await this.assertUnregistered(nameHash)
  }

  /** Refuses (409) a name the L1 NameRegistry holds, and 503 when the registry cannot be read. */
  private async assertUnregistered(nameHash: Hex): Promise<void> {
    const nameRegistered = this.nameRegistered
    if (!nameRegistered) throw registryUnavailable()
    let registered: boolean
    try {
      registered = await nameRegistered(nameHash)
    } catch {
      throw registryUnavailable()
    }
    if (registered) throw nameTaken()
  }

  /** A nullifier as the 32 bytes `name_grants.earned_by` stores. */
  private nullifierBytes(n: bigint): Buffer {
    return Buffer.from(n.toString(16).padStart(64, "0"), "hex")
  }

  /**
   * Mints the grant a past zk.money user's proof earns for the tag they chose, before any passkey
   * exists. The grant holds the name and prices it as a drawn one; 409 when the name is not free.
   * `earnedBy` is the proof's nullifier, which a lost reply re-issues against. `spend` burns the
   * proof in the mint's transaction, so a grant that is not minted spends nothing.
   */
  async mintEarnedGrant(
    nameHash: Hex,
    earnedBy: bigint,
    spend: (client: PoolClient) => Promise<unknown>,
  ): Promise<{ grantToken: string; expiresAt: number }> {
    await this.assertGrantable(nameHash)
    const nowSeconds = await this.nowSeconds(PROBE_CLOCK_FRESH_MS)
    const grant = newEarnedGrant()
    let minted: boolean
    try {
      minted = await this.policy.mintDrawnGrant(
        grant.tokenHash,
        nameHash,
        grant.expiresAt,
        nowSeconds,
        "earned",
        this.nullifierBytes(earnedBy),
        spend,
      )
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw new HttpError(503, "name policy store unavailable")
    }
    if (!minted) throw nameTaken()
    return grant.reply
  }

  /**
   * A new token for the unspent grant `earnedBy` holds on the name, for a reply that never arrived.
   * The old token stops binding in the same write, so a re-issue that fails keeps the first grant.
   * Undefined when the proof holds no such grant.
   */
  async reissueEarnedGrant(
    nameHash: Hex,
    earnedBy: bigint,
  ): Promise<{ grantToken: string; expiresAt: number } | undefined> {
    if (!(await this.holdsEarnedGrant(nameHash, earnedBy))) return undefined
    await this.assertUnregistered(nameHash)
    const nowSeconds = await this.nowSeconds(PROBE_CLOCK_FRESH_MS)
    const grant = newEarnedGrant()
    let reissued: boolean
    try {
      reissued = await this.policy.reissueEarnedGrant(
        grant.tokenHash,
        nameHash,
        grant.expiresAt,
        nowSeconds,
        this.nullifierBytes(earnedBy),
      )
    } catch {
      throw new HttpError(503, "name policy store unavailable")
    }
    return reissued ? grant.reply : undefined
  }

  /** Whether `earnedBy` holds an unspent earned grant on `nameHash`. */
  async holdsEarnedGrant(nameHash: Hex, earnedBy: bigint): Promise<boolean> {
    try {
      return await this.policy.holdsEarnedGrant(nameHash, this.nullifierBytes(earnedBy))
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

    // The global name-availability gate runs ahead of the per-device claim ledger: a
    // blocked or already-reserved-elsewhere name must fail before a nonce is spent or a signature
    // produced. The deadline passed here is the reservation HOLD (campaign spec: a reserved tag is
    // held while its owner queues, 7 days at most) — the store anchors it at the first reserve
    // and a re-sign inside a live hold never extends it. The NameClaim's own deadline stays the
    // short validity window; re-signing refreshes the claim, not the hold.

    // The first presentation binds the grant to this verified bootstrap identity before
    // reservation. That identity may retry it after a later failure, while another identity cannot
    // take it over. A token presented against any other name is refused without being bound.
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
      // A past user's earned grant proved its eligibility already; it prices as a drawn name.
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

    // The reduced path is decided before the claim ledger so its refusals spend no attempt. A drawn
    // name is free on its own: it spends no entitlement and binds no ticket.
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

    let claim: { signature: Hex; nonce: bigint; deadline: bigint }
    if (reservation.kind === "issued") {
      claim = reservation
    } else if (reservation.kind === "conflict") {
      // The three 409 classes carry machine-readable reasons: all are wait-and-retry states on the
      // caller's own device+name, and without the reason a client can only render "may be taken".
      throw new HttpError(409, "a still-live NameClaim binds this device/name to another address", {
        details: { reason: "claim_conflict" },
      })
    } else if (reservation.kind === "inflight") {
      throw new HttpError(409, "a NameClaim for this device/name is already in flight", {
        details: { reason: "claim_inflight" },
      })
    } else if (reservation.kind === "exhausted") {
      // The reason distinguishes this from the route limiter's 429: only THIS class may
      // terminal-fail a client-side registration; a rate-limit 429 must only back off.
      throw new HttpError(429, "too many NameClaim attempts for this device/name", {
        details: { reason: "claim_attempts_exhausted" },
      })
    } else {
      // reservation.kind === "reserved": sign under the held reservation, then finalize.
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

    // Stamped before the claim is answered, so a 200 always has its evidence on the hold; a failure
    // here is a retryable 503 whose retry replays the issued claim and stamps again.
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
      subject: input.credentialSubject,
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

  /**
   * Whether this request's subject holds an entitlement. Read against the address the credential
   * gate recovered, so a caller cannot price someone else's name by naming their key. A store
   * outage reads as "not earned": quoting the standard schedule is the safe side of that failure,
   * since the alternative is handing out a free tag on a failed lookup.
   */
  private async earnedReducedTerms(subject: Address | undefined): Promise<boolean> {
    if (!subject) return false
    try {
      return (await this.policy.entitlementFor(subject)) !== undefined
    } catch (err) {
      console.error("[domain] entitlement lookup failed, quoting the standard schedule:", err)
      return false
    }
  }

  /**
   * The reduced schedule is quoted to the subject's own OxideAccount only, so an entitlement
   * cannot price a stranger's registration. The paid path takes any owner.
   */
  private assertOwnerIsSubject(owner: Address, subject: Address): void {
    if (this.predictAccount(subject).toLowerCase() !== owner.toLowerCase()) {
      throw new HttpError(403, "userAddress is not the account of the credential's subject", {
        details: { reason: "owner_subject_mismatch" },
      })
    }
  }

  /**
   * A ticket fee of 0 or below the sweep fee can never register: RegistrationController reverts
   * with FeeBelowRelayerFee. Refused rather than signed, and never swapped for a paid quote the
   * subject did not agree to.
   */
  private assertRegistrable(schedule: TermsSchedule): void {
    if (schedule.fee <= 0n || schedule.fee < this.config.registrationSweepFee) {
      throw new HttpError(503, "the ticket schedule cannot register — fee below the sweep fee", {
        details: { reason: "reduced_schedule_invalid" },
      })
    }
  }

  /**
   * The ticket to spend on this name: one already bound to it, else an unbound one, else one bound
   * elsewhere for the store to move or refuse. None when the subject holds no ticket (an
   * entitlement the campaign granted). A lookup failure refuses the sign: pricing a ticket
   * holder without its ticket would hand out a slot the ticket never pays for.
   */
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

  /**
   * Signs the terms the store quotes for this name: the reduced schedule when the subject holds an
   * entitlement and the campaign cap has room, the standard one otherwise. A store or signer fault
   * degrades to "no terms" rather than failing the whole sign — the NameClaim above is the
   * essential grant, and absent terms the contract's immutable schedule still lets the caller
   * register. A persisted earned or standard schedule the sweep could never clear is never signed
   * either: the claim goes out without terms. A refusal (a ticket bound elsewhere, a name whose
   * terms already registered, a ticket quote that cannot register) fails the sign instead, as does
   * a drawn name left without terms, since its terms are what make it free. The signature binds
   * the persisted nonce and fee, so a re-sign after a config change re-quotes them with a fresh
   * deadline and a minimum no higher than the current schedule's.
   */
  private async maybeSignTerms(
    nameHash: Hex,
    owner: Address,
    deadline: bigint,
    sign: {
      earned: boolean
      drawn: boolean
      nowSeconds: number
      keyId: string
      subject?: Address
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
            subject: sign.subject,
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
        if (err instanceof NameHeldError) {
          throw new HttpError(409, "this name is reserved by another user", {
            details: { reason: "name_reserved" },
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
        // A sticky row from a misconfigured ticket schedule is refused here, at re-sign time.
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
