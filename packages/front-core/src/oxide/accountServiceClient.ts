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
  goldenTicket?: { threshold: string; schedule?: { fee: string; minDeposit: string } } | null
}

export interface GoldenTicketRedeemRequest {
  proof: Hex
  root: Hex
  blockNumber: number
  nullifier: Hex
  classIds?: [Hex, Hex]
  owner?: Hex
}

export interface GoldenTicketRedeemResponse {
  status: "created" | "repeat"
}

export interface PastUserClaimRequest {
  proof: Hex
  publicInputs: [Hex, Hex, Hex, Hex]
}

export type PastUserClaimResponse = GoldenTicketRedeemResponse

export interface BootstrapKeyProvider {
  readonly subject: string
  signClientDataHash(clientDataHash: Uint8Array): Promise<Hex>
}

export { BOOTSTRAP_SIGNATURE_HEADER }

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

export const GOLDEN_TICKET_PREIMAGE = (nullifier: string, owner: string): string =>
  `OBSIDION_ACCT_AUTH_V1:GOLDEN_TICKET:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

export const PAST_USER_PREIMAGE = (nullifier: string, owner: string): string =>
  `OBSIDION_ACCT_AUTH_V1:PAST_USER:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

export type AvailabilityStatus = "available" | "reserved" | "blocked"
export type AvailabilityDetails = {
  status: AvailabilityStatus
  blocked: boolean
  grantValid?: boolean
  grantBound?: boolean
}

const NAME_HASH_HEX = /^0x[0-9a-fA-F]{64}$/

const readOnlyCall = (path: string) =>
  new WalletError(
    "invariant",
    `AccountServiceClient is read-only — cannot call gated route ${path}`,
  )

export function accountServiceRefusal(err: unknown): Readonly<Record<string, string>> | undefined {
  return err instanceof WalletError && err.code === "accountService.refused" ? err.data : undefined
}

export function isClaimAttemptsExhausted(err: unknown): boolean {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 429 && data?.reason === "claim_attempts_exhausted"
}

export function claimRefusalReason(err: unknown): string | undefined {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 409 ? data?.reason : undefined
}

export function isClaimConflict(err: unknown): boolean {
  return claimRefusalReason(err) === "claim_conflict"
}

const SELF_CLEARING_REFUSALS: readonly string[] = [
  "claim_conflict",
  "claim_inflight",
  "claim_superseded",
]

export const CLAIM_RETRY_BUDGET_MS = 30_000
const CLAIM_RETRY_BASE_MS = 400
const CLAIM_RETRY_MAX_GAP_MS = 6_000

export interface ClaimRetryOptions {
  budgetMs?: number
  onWait?: (reason: string) => void
  now: () => number
  seconds: ReadonlyStore<number>
}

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

export function isNameReserved(err: unknown): boolean {
  const data = accountServiceRefusal(err)
  return Number(data?.status) === 409 && data?.reason === "name_reserved"
}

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
      bootstrapProvider?: BootstrapKeyProvider
      grantToken?: string
    } & (
      | {
          readOnly: true
        }
      | {
          readOnly?: false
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

  get subject(): string | undefined {
    return this.bootstrapProvider?.subject
  }

  private timestamp(path: string): number {
    if (!this.now) throw readOnlyCall(path)
    return Math.floor(this.now() / 1000)
  }

  async signDomain(req: {
    nameHash: Hex
    userAddress: Hex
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

    const keyId = req.keyId ?? "test"
    return this.postGated("/domain/sign", {
      keyId,
      nameHash: req.nameHash,
      userAddress: req.userAddress,
      grantToken: this.grantToken,
    })
  }

  async domainInfo(): Promise<DomainInfoResponse> {
    return this.exchange("/domain/info", { method: "GET" })
  }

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

  async inviteCode(): Promise<string> {
    const { code } = await this.signedInvite<{ code?: unknown }>("/domain/invite", "CODE")
    if (typeof code !== "string" || !code)
      throw new WalletError(
        "accountService.malformed",
        "account-service /domain/invite answered with a malformed body",
      )
    return code
  }

  async attributeInvite(code: string): Promise<void> {
    await this.signedInvite("/domain/invite/attribute", "ATTRIBUTE", code)
  }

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

  async claimedNames(req: { timeoutMs: number; keyId?: string }): Promise<Hex[]> {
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

  async drawName(ensDomain: string): Promise<DrawnNameResponse> {
    return this.post("/domain/draw", { ensDomain })
  }

  async pastUserGrant(req: {
    proof: Hex
    publicInputs: readonly [Hex, Hex, Hex, Hex]
    nameHash: Hex
  }): Promise<{ grantToken: string; expiresAt: number }> {
    return this.post("/domain/eligibility/grant", req)
  }

  async pastUserLink(req: { signature: Hex }): Promise<{ link?: string; spent?: boolean }> {
    return this.post("/domain/eligibility/link", req)
  }

  async availableName(nameHash: Hex): Promise<AvailabilityStatus> {
    return (await this.availableNameDetails(nameHash)).status
  }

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
