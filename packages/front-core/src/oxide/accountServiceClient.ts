/**
 * AccountServiceClient — drives Obsidion's account-service `/domain` routes. Every mutating route is
 * bootstrap-key gated: the client builds a service-namespaced preimage, `sha256`es it, and the
 * wallet's bootstrap key signs the digest into `BOOTSTRAP_SIGNATURE_HEADER`. `testMode` clients
 * (web on sandbox, where the server gate is a pass-through) send none.
 */

import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import { BOOTSTRAP_SIGNATURE_HEADER } from "@obsidion/core/constants"
import type { DrawnNameResponse, NameClaimResponse } from "@obsidion/core/types"
import type { Hex } from "viem"
import { WalletError } from "../engine/errors"
import { within } from "../engine/runtime/runtime"
import { clockPasses } from "../engine/store/clock"
import type { ReadonlyStore } from "../engine/store/store"

export interface DomainInfoResponse {
  service: string
  registry: Hex
  chainId: string
  domainOwner: Hex
  domainOwnerPubKey: Hex
  /**
   * What a paylink must hold to buy the ticket schedule, and the schedule itself (base units),
   * so a signup can price the registration slice before it spends a ticket. Null when tickets are
   * not accepted.
   */
  goldenTicket?: { threshold: string; schedule?: { fee: string; minDeposit: string } } | null
  /**
   * What a link SIPA must hold to buy the ticket schedule, the funders whose links buy it and the
   * schedule (base units). Null when link tickets are not accepted.
   */
  linkTicket?: {
    factory: Hex
    token: Hex
    threshold: string
    funders: Hex[]
    schedule: { fee: string; minDeposit: string }
  } | null
}

/** A link SIPA's ticket: the link, and its key's signature naming the bootstrap subject. */
export interface LinkTicketRedeemRequest {
  linkKey: Hex
  funder: Hex
  /** Unix seconds, decimal. */
  expiry: string
  /** The link key's signature over {@link LINK_TICKET_KEY_MESSAGE}. */
  signature: Hex
  /** testMode only: the bootstrap address the signature names. Ignored when a bootstrap provider is set. */
  owner?: Hex
}

/** A golden ticket proof and its public claim; the server supplies threshold and token. */
export interface GoldenTicketRedeemRequest {
  proof: Hex
  root: Hex
  blockNumber: number
  nullifier: Hex
  /** Direct then email class ids the proof was made for; the server checks each is reviewed. */
  classIds?: [Hex, Hex]
  /** testMode only: the bootstrap address the proof names. Ignored when a bootstrap provider is set. */
  owner?: Hex
}

export interface GoldenTicketRedeemResponse {
  status: "created" | "repeat"
}

export interface PastUserClaimRequest {
  proof: Hex
  /** The circuit's public inputs in ABI order: merkle_root, category, owner, nullifier. */
  publicInputs: [Hex, Hex, Hex, Hex]
}

export type PastUserClaimResponse = GoldenTicketRedeemResponse

/**
 * Produces the bootstrap-key request-auth header for `/domain/sign` (backend `BootstrapKeyCredential`,
 * PR #1174). The wallet's own bootstrap key signs the request's `clientDataHash` directly — a RAW
 * secp256k1 signature over the 32-byte digest, no EIP-191/712 prefix — and the server recovers the
 * subject from it. This is a REQUEST-AUTH signature, distinct from the on-chain `consentSig`.
 */
export interface BootstrapKeyProvider {
  /** The bootstrap EOA address (lowercased) — the subject the server binds the claim to, sent as `keyId`. */
  readonly subject: string
  /** Raw ECDSA (secp256k1) signature over the 32-byte `clientDataHash`. */
  signClientDataHash(clientDataHash: Uint8Array): Promise<Hex>
}

export { BOOTSTRAP_SIGNATURE_HEADER }

// ── Request-auth preimages (byte-identical to the account-service routers) ─────

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export const DOMAIN_RESERVATION_PREIMAGE = (subject: string, timestamp: number): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:${subject.toLowerCase()}:${timestamp}`

export type InviteRoute = "CODE" | "ATTRIBUTE" | "STATUS"

export const INVITE_PREIMAGE = (
  route: InviteRoute,
  subject: string,
  timestamp: number,
  code = "",
): string => `OBSIDION_ACCT_AUTH_V1:INVITE_${route}:${subject.toLowerCase()}:${timestamp}:${code}`

export interface InviteStatus {
  pending: number
  credited: number
}

/** Request-auth preimage of `POST /domain/link-ticket`; mirrors the service's. */
export const LINK_TICKET_PREIMAGE = (
  linkKey: string,
  funder: string,
  expiry: string,
  owner: string,
): string =>
  `OBSIDION_ACCT_AUTH_V1:LINK_TICKET:${linkKey.toLowerCase()}:${funder.toLowerCase()}:${expiry}:${owner.toLowerCase()}`

/** What a link's key signs to hand its ticket to `subject`, for the link SIPA at `sipa`; mirrors the service's. */
export const LINK_TICKET_KEY_MESSAGE = (sipa: string, subject: string): string =>
  `OBSIDION_ACCT_AUTH_V1:LINK_TICKET_KEY:${sipa.toLowerCase()}:${subject.toLowerCase()}`

export const GOLDEN_TICKET_PREIMAGE = (nullifier: string, owner: string): string =>
  `OBSIDION_ACCT_AUTH_V1:GOLDEN_TICKET:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

export const PAST_USER_PREIMAGE = (nullifier: string, owner: string): string =>
  `OBSIDION_ACCT_AUTH_V1:PAST_USER:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

/** How the global name gate sees a tag: blocklisted, held by a live reservation, or free. */
export type AvailabilityStatus = "available" | "reserved" | "blocked"
/** A name can be both reserved and blocklisted; status keeps the existing primary result. */
export type AvailabilityDetails = {
  status: AvailabilityStatus
  blocked: boolean
  grantValid?: boolean
  grantBound?: boolean
}

const NAME_HASH_HEX = /^0x[0-9a-fA-F]{64}$/

/** A gated route was called on a read-only (detection) client. */
const readOnlyCall = (path: string) =>
  new WalletError(
    "invariant",
    `AccountServiceClient is read-only — cannot call gated route ${path}`,
  )

/**
 * An account-service refusal's `data`: its `status`, the body's `error` and `reason`, and the
 * `Retry-After` seconds as `retryAfterSec`. Undefined for any other error.
 */
export function accountServiceRefusal(err: unknown): Readonly<Record<string, string>> | undefined {
  return err instanceof WalletError && err.code === "accountService.refused" ? err.data : undefined
}

/** The NameClaim attempts budget for this (device, name) is spent — the only terminal 429. */
export function isClaimAttemptsExhausted(err: unknown): boolean {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 429 && data?.reason === "claim_attempts_exhausted"
}

/**
 * The machine-readable refusal reason a /domain/sign 409 carries. `claim_inflight` (our own
 * reservation is mid-sign) and `claim_superseded` (a concurrent request re-issued the reservation)
 * clear within seconds. `claim_conflict` (a still-live grant binds this device+name to a different
 * address) clears only when that grant's deadline lapses: no retry inside the window can succeed.
 * None of them means "the name is taken".
 */
export function claimRefusalReason(err: unknown): string | undefined {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 409 ? data?.reason : undefined
}

export function isClaimConflict(err: unknown): boolean {
  return claimRefusalReason(err) === "claim_conflict"
}

/** The three refusals above that end on their own. Every other one is terminal to a retry. */
const SELF_CLEARING_REFUSALS: readonly string[] = [
  "claim_conflict",
  "claim_inflight",
  "claim_superseded",
]

/**
 * How long `withClaimRetry` waits a refusal out. Neither bound that ends one is readable from the
 * client: `claim_inflight` ends with the service's reservation lease and `claim_conflict` with the
 * issued grant's validity window, and no route or config profile publishes either. The budget is
 * sized for what actually races on this path (a concurrent sign, a superseded reservation) and
 * stops far short of the minutes an abandoned lease or a live grant can take. Past it the caller
 * tells the user to come back rather than holding a spinner open.
 */
export const CLAIM_RETRY_BUDGET_MS = 30_000
const CLAIM_RETRY_BASE_MS = 400
const CLAIM_RETRY_MAX_GAP_MS = 6_000

export interface ClaimRetryOptions {
  /** Wall-clock budget across attempts. A request already in flight is never cut short. */
  budgetMs?: number
  /** Fires once, with the reason, when the first refusal turns the call into a wait. */
  onWait?: (reason: string) => void
  /** The page's wall time, ms epoch: the budget counts on it. */
  now: () => number
  /** The page's seconds clock: each wait ends on its tick. */
  seconds: ReadonlyStore<number>
}

/**
 * Runs `attempt`, waiting out the self-clearing `/domain/sign` refusals with exponential backoff.
 * Anything else — a terminal refusal, a spent attempts budget, a network fault — propagates on the
 * first throw, so only a state the service itself calls wait-and-retry ever costs the caller a wait.
 * The refusal that ends the wait is what surfaces, so callers can still name what they waited for.
 */
export async function withClaimRetry<T>(
  attempt: () => Promise<T>,
  opts: ClaimRetryOptions,
): Promise<T> {
  const deadline = opts.now() + (opts.budgetMs ?? CLAIM_RETRY_BUDGET_MS)
  let waiting = false
  for (let tries = 0; ; tries++) {
    try {
      return await attempt()
    } catch (err) {
      const reason = claimRefusalReason(err)
      if (reason === undefined || !SELF_CLEARING_REFUSALS.includes(reason)) throw err
      const backoff = Math.min(CLAIM_RETRY_MAX_GAP_MS, CLAIM_RETRY_BASE_MS * 2 ** tries)
      const asked = accountServiceRefusal(err)?.retryAfterSec
      const gap = asked === undefined ? backoff : Math.max(backoff, Number(asked) * 1000)
      if (opts.now() + gap > deadline) throw err
      if (!waiting) {
        waiting = true
        opts.onWait?.(reason)
      }
      await clockPasses(opts.seconds, opts.now() + gap)
    }
  }
}

/** The name-policy 409: the name is reserved by another user. */
export function isNameReserved(err: unknown): boolean {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 409 && data?.reason === "name_reserved"
}

/** The name-policy 403: the name is blocklisted and can never be claimed. */
export function isNameBlocked(err: unknown): boolean {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 403 && data?.reason === "name_blocked"
}

const DEFAULT_TIMEOUT_MS = 120_000

export class AccountServiceClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly testMode: boolean
  private readonly readOnly: boolean
  private readonly bootstrapProvider?: BootstrapKeyProvider
  private readonly grantToken?: string
  private readonly now?: () => number

  constructor(
    baseUrl: string,
    opts: {
      timeoutMs?: number
      testMode?: boolean
      /** Bootstrap-key request auth for `/domain/sign` — the sole gate registration uses (PR #1174). */
      bootstrapProvider?: BootstrapKeyProvider
      /** Single-use token from a `?grant=` link, waiving the blocklist for the one name it names. */
      grantToken?: string
    } & (
      | {
          /**
           * Detection mode: construction needs no credential provider, open routes work, and gated
           * routes throw — even under testMode, so a test can't accidentally mutate through a client
           * meant only to read.
           */
          readOnly: true
        }
      | {
          readOnly?: false
          /** The page's wall time, ms epoch: a gated request signs its timestamp. */
          now: () => number
        }
    ),
  ) {
    if (!baseUrl) throw new WalletError("invariant", "AccountServiceClient: empty baseUrl")
    if (!opts.readOnly && !opts.testMode && !opts.bootstrapProvider) {
      throw new WalletError(
        "invariant",
        "AccountServiceClient: a bootstrapProvider is required outside testMode",
      )
    }
    this.baseUrl = baseUrl.replace(/\/$/, "")
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.testMode = opts.testMode ?? false
    this.readOnly = opts.readOnly ?? false
    this.bootstrapProvider = opts.bootstrapProvider
    this.grantToken = opts.grantToken
    this.now = opts.readOnly ? undefined : opts.now
  }

  /** The subject gated calls must carry as `keyId`: the bootstrap key's address. */
  get subject(): string | undefined {
    return this.bootstrapProvider?.subject
  }

  /** A gated request's signed timestamp, in seconds. A read-only client has no clock to sign with. */
  private timestamp(path: string): number {
    if (!this.now) throw readOnlyCall(path)
    return Math.floor(this.now() / 1000)
  }

  /**
   * POST /domain/sign — gated; returns the EIP-712 NameClaim plus the operator-signed terms when configured.
   *
   * Bootstrap-key gated (PR #1174): the bootstrap provider signs the request's `clientDataHash` and
   * the recovered address is both the header signer and the `keyId` the server binds the claim to,
   * so `keyId` is taken from the provider, not the caller. Under `testMode` (sandbox, the e2e) the
   * signature gate is a pass-through that takes the declared `keyId` as the subject: the provider's
   * subject when one is set, so a prior golden-ticket entitlement is priced for the same subject,
   * else the caller's synthetic id.
   */
  async signDomain(req: {
    nameHash: Hex
    userAddress: Hex
    /** Synthetic keyId for testMode without a bootstrap provider; ignored when one is set. */
    keyId?: string
  }): Promise<NameClaimResponse> {
    if (this.readOnly) throw readOnlyCall("/domain/sign")

    if (this.bootstrapProvider) {
      const body = {
        keyId: this.bootstrapProvider.subject,
        nameHash: req.nameHash,
        userAddress: req.userAddress,
        grantToken: this.grantToken,
      }
      const preimage = DOMAIN_SIGN_PREIMAGE(req.nameHash, req.userAddress)
      return this.postBootstrapSigned("/domain/sign", preimage, body)
    }

    // testMode without a bootstrap key: the caller's synthetic id (or a placeholder).
    const keyId = req.keyId ?? "test"
    return this.postGated("/domain/sign", {
      keyId,
      nameHash: req.nameHash,
      userAddress: req.userAddress,
      grantToken: this.grantToken,
    })
  }

  /** GET /domain/info — open route. */
  async domainInfo(): Promise<DomainInfoResponse> {
    return this.exchange("/domain/info", { method: "GET" })
  }

  /**
   * POST /domain/golden-ticket — spend a paylink's golden ticket for the reduced schedule. The
   * proof is bound to this client's bootstrap subject, which also signs the request.
   */
  async redeemGoldenTicket(req: GoldenTicketRedeemRequest): Promise<GoldenTicketRedeemResponse> {
    if (this.readOnly) throw readOnlyCall("/domain/golden-ticket")
    const owner = (this.bootstrapProvider?.subject ?? req.owner)?.toLowerCase()
    if (!owner)
      throw new WalletError(
        "invariant",
        "redeemGoldenTicket: no bootstrap subject to bind the ticket to",
      )
    const body = {
      keyId: owner,
      proof: req.proof,
      root: req.root,
      blockNumber: req.blockNumber,
      owner,
      nullifier: req.nullifier,
      classIds: req.classIds,
    }
    const preimage = GOLDEN_TICKET_PREIMAGE(req.nullifier, owner)
    return this.postBootstrapSigned("/domain/golden-ticket", preimage, body)
  }

  /**
   * POST /domain/link-ticket — spend a link SIPA's ticket for the reduced schedule. The link key's
   * signature names this client's bootstrap subject, which also signs the request.
   */
  async redeemLinkTicket(req: LinkTicketRedeemRequest): Promise<GoldenTicketRedeemResponse> {
    if (this.readOnly) throw readOnlyCall("/domain/link-ticket")
    const owner = (this.bootstrapProvider?.subject ?? req.owner)?.toLowerCase()
    if (!owner)
      throw new WalletError(
        "invariant",
        "redeemLinkTicket: no bootstrap subject to bind the ticket to",
      )
    const body = {
      keyId: owner,
      owner,
      linkKey: req.linkKey,
      funder: req.funder,
      expiry: req.expiry,
      signature: req.signature,
    }
    const preimage = LINK_TICKET_PREIMAGE(req.linkKey, req.funder, req.expiry, owner)
    return this.postBootstrapSigned("/domain/link-ticket", preimage, body)
  }

  /**
   * POST /domain/eligibility/claim — spend a past-user proof for the earned schedule. The proof's
   * public `owner` is this client's bootstrap subject, which also signs the request.
   */
  async claimPastUser(req: PastUserClaimRequest): Promise<PastUserClaimResponse> {
    if (this.readOnly) throw readOnlyCall("/domain/eligibility/claim")
    const keyId = this.bootstrapProvider?.subject.toLowerCase()
    if (!keyId)
      throw new WalletError("invariant", "claimPastUser: no bootstrap subject to bind the proof to")
    const [, , owner, nullifier] = req.publicInputs
    const body = { keyId, proof: req.proof, publicInputs: req.publicInputs }
    return this.postBootstrapSigned(
      "/domain/eligibility/claim",
      PAST_USER_PREIMAGE(nullifier, owner),
      body,
    )
  }

  private async postBootstrapSigned<T>(path: string, preimage: string, body: unknown): Promise<T> {
    if (this.bootstrapProvider && !this.testMode) {
      const clientDataHash = sha256(Buffer.from(preimage, "utf-8"))
      const signature = await this.bootstrapProvider.signClientDataHash(clientDataHash)
      return this.post(path, body, { [BOOTSTRAP_SIGNATURE_HEADER]: signature })
    }
    return this.postGated(path, body)
  }

  /** GET /domain/invite — the caller's invite code, created on the first call. */
  async inviteCode(): Promise<string> {
    const { code } = await this.signedInvite<{ code?: unknown }>("/domain/invite", "CODE")
    if (typeof code !== "string" || !code)
      throw new WalletError(
        "accountService.malformed",
        "account-service /domain/invite answered with a malformed body",
      )
    return code
  }

  /** POST /domain/invite/attribute — names the code this signup came from. */
  async attributeInvite(code: string): Promise<void> {
    await this.signedInvite("/domain/invite/attribute", "ATTRIBUTE", code)
  }

  /** GET /domain/invite/status — the caller's referrals, by credit state. */
  async inviteStatus(): Promise<InviteStatus> {
    return this.signedInvite("/domain/invite/status", "STATUS")
  }

  private async signedInvite<T>(path: string, route: InviteRoute, code?: string): Promise<T> {
    const timestamp = this.timestamp(path)
    if (!this.bootstrapProvider)
      throw new WalletError("invariant", `AccountServiceClient: ${path} needs a bootstrap provider`)
    const keyId = this.bootstrapProvider.subject
    const preimage = INVITE_PREIMAGE(route, keyId, timestamp, code)
    const headers = {
      [BOOTSTRAP_SIGNATURE_HEADER]: await this.bootstrapProvider.signClientDataHash(
        sha256(Buffer.from(preimage, "utf-8")),
      ),
    }
    if (code !== undefined) return this.post(path, { keyId, timestamp, code }, headers)
    const search = `?${new URLSearchParams({ keyId, timestamp: String(timestamp) })}`
    return this.exchange(path, { headers }, { search })
  }

  /**
   * POST /domain/reservation — gated, read-only: the name hashes this client's bootstrap key has
   * claimed. `timeoutMs` bounds the whole exchange, the reply body included, and ends it with a
   * `timeout` code, never an `AbortError`, which web sign-in reads as a closed passkey prompt.
   * Anything but a well-formed list throws, so no failure can read as "no claims". Never retried
   * and never sends the grant token, which only `/domain/sign` spends.
   */
  async claimedNames(req: {
    timeoutMs: number
    /** Synthetic keyId for testMode only; ignored when a bootstrap provider is set. */
    keyId?: string
  }): Promise<Hex[]> {
    const path = "/domain/reservation"
    const timestamp = this.timestamp(path)
    let keyId: string
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (this.bootstrapProvider && !this.testMode) {
      keyId = this.bootstrapProvider.subject
      const clientDataHash = sha256(
        Buffer.from(DOMAIN_RESERVATION_PREIMAGE(keyId, timestamp), "utf-8"),
      )
      headers[BOOTSTRAP_SIGNATURE_HEADER] = await this.bootstrapProvider.signClientDataHash(
        clientDataHash,
      )
    } else if (this.testMode) {
      keyId = req.keyId ?? "test"
    } else {
      throw new WalletError("invariant", `AccountServiceClient: ${path} needs a bootstrap provider`)
    }

    const body = await this.exchange<{ nameHashes?: unknown } | null>(
      path,
      { method: "POST", headers, body: JSON.stringify({ keyId, timestamp }) },
      { ms: req.timeoutMs },
    )
    const nameHashes = body?.nameHashes
    if (
      !Array.isArray(nameHashes) ||
      !nameHashes.every((h) => typeof h === "string" && NAME_HASH_HEX.test(h))
    ) {
      throw new WalletError(
        "accountService.malformed",
        `account-service ${path} answered with a malformed body`,
      )
    }
    return nameHashes as Hex[]
  }

  /**
   * GET /domain/available probes the global name policy. With a grant, POST keeps the bearer token
   * out of the URL and checks revocation and binding without consuming it. `/domain/sign` decides the claim.
   */
  async availableNameDetails(
    nameHash: Hex,
    grantToken?: string,
    bootstrap?: string,
  ): Promise<AvailabilityDetails> {
    const details = grantToken
      ? await this.post<AvailabilityDetails>("/domain/available", {
          nameHash,
          grantToken,
          ...(bootstrap ? { bootstrap } : {}),
        })
      : await this.exchange<AvailabilityDetails>(
          "/domain/available",
          { method: "GET" },
          {
            search: `?nameHash=${nameHash}`,
          },
        )
    const { status, blocked, grantValid, grantBound } = details
    if (grantToken && (typeof grantValid !== "boolean" || typeof grantBound !== "boolean")) {
      throw new WalletError(
        "accountService.malformed",
        "account-service /domain/available omitted grant state",
      )
    }
    return {
      status,
      blocked: blocked ?? status === "blocked",
      ...(grantToken ? { grantValid, grantBound } : {}),
    }
  }

  /**
   * POST /domain/draw — open: a random free name under `ensDomain`, with the grant the later sign
   * spends. It needs no credential, and a draw sent again only leaves an unspent grant to expire.
   */
  async drawName(ensDomain: string): Promise<DrawnNameResponse> {
    return this.post("/domain/draw", { ensDomain })
  }

  /**
   * POST /domain/eligibility/grant — open; spends a past-user proof once for a grant on `nameHash`,
   * before any passkey exists. The proof is the credential, its `owner` unused.
   */
  async pastUserGrant(req: {
    proof: Hex
    publicInputs: readonly [Hex, Hex, Hex, Hex]
    nameHash: Hex
  }): Promise<{ grantToken: string; expiresAt: number }> {
    return this.post("/domain/eligibility/grant", req)
  }

  /** Existing status-only view for callers that do not need the simultaneous blocklist state. */
  async availableName(nameHash: Hex): Promise<AvailabilityStatus> {
    return (await this.availableNameDetails(nameHash)).status
  }

  /** The testMode pass-through: the server's gate takes the declared `keyId` unsigned. */
  private async postGated<T>(path: string, body: unknown): Promise<T> {
    if (this.readOnly) throw readOnlyCall(path)
    return this.post(path, body)
  }

  private async post<T>(
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    return this.exchange(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    })
  }

  /**
   * One request and its reply body, bounded by `ms`. Past it the request aborts and the call throws
   * a `timeout` code, never an `AbortError`, which web sign-in reads as a closed passkey prompt.
   * A failed request is never sent again: whoever owns the read retries it.
   */
  private async exchange<T>(
    path: string,
    init: RequestInit,
    { search = "", ms = this.timeoutMs }: { search?: string; ms?: number } = {},
  ): Promise<T> {
    const controller = new AbortController()
    const answered = fetch(`${this.baseUrl}${path}${search}`, {
      ...init,
      signal: controller.signal,
    }).then((res) => this.parse<T>(res))
    return within(answered, `account-service ${path}`, { ms }).finally(() => controller.abort())
  }

  /** A refusal throws `accountService.refused`; see `accountServiceRefusal` for its `data`. */
  private async parse<T>(res: Response): Promise<T> {
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({} as Record<string, unknown>))
      const body: Record<string, unknown> =
        typeof errBody === "object" && errBody !== null ? errBody : {}
      const data: Record<string, string> = { status: String(res.status) }
      if ("error" in body) data.error = String(body.error)
      if (typeof body.reason === "string") data.reason = body.reason
      const retryAfter = res.headers.get("Retry-After")
      if (retryAfter !== null && /^\d+$/.test(retryAfter)) data.retryAfterSec = retryAfter
      throw new WalletError("accountService.refused", data.error ?? res.statusText, { data })
    }
    return res.json() as Promise<T>
  }
}
