import type { Query, QueryFactory } from "../../../engine/runtime/query"
import { WalletError } from "../../../engine/errors"
import { PREDICATE_CHAINS } from "./predicateChains"

const PREDICATE_BASE_URL = "https://api.predicate.io"
const DEFAULT_TIMEOUT_MS = 5_000
// Blocked verdicts are held briefly so a user staring at the field doesn't re-query on every
// keystroke, but a policy change is picked up soon after.
const BLOCKED_TTL_MS = 60_000

export interface PredicateScreeningConfig {
  /** Predicate `x-api-key`. Omit when `baseUrl` points at a proxy that injects the key server-side. */
  apiKey?: string
  /** Managed policy id (`x-managed-policy-…`) sent as `verification_hash`; defines what counts as blocked. */
  verificationHash: string
  /** Predicate's chain name for the build's L1: `ethereum`, or `sepolia` on testnet. */
  chain: string
  /** Predicate API base; their staging tier is `https://staging.api.predicate.io`. Default production. */
  baseUrl?: string
  /** Per-request timeout. Default DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number
}

/** Machine code + user-facing message Predicate attaches to a non-compliant verdict. */
export interface ScreeningReason {
  code: string
  message: string
}

export type ScreeningVerdict = { compliant: true } | { compliant: false; reason?: ScreeningReason }

/**
 * Screens an L1 address against a compliance policy. `screen` THROWS on transport failure —
 * callers must treat a throw as "verdict unknown" and fail closed, never as a pass.
 */
export interface AddressScreener {
  /** `chainId` is the chain the address sends from; none means the build's L1. */
  screen(address: string, chainId?: number): Promise<ScreeningVerdict>
}

/** For builds with no screening configured (sandbox / local dev): every address passes. */
export const passThroughScreener: AddressScreener = {
  screen: () => Promise.resolve({ compliant: true }),
}

interface PredicateAttestationResponse {
  is_compliant: boolean
  reason?: ScreeningReason
}

/**
 * Predicate `/v2/attestation` client, the endpoint oxide's relayer also screens a release with when
 * it is configured to. Uncached: {@link screenings} keeps the verdicts.
 */
export class PredicateScreeningService implements AddressScreener {
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(private readonly config: PredicateScreeningConfig) {
    this.baseUrl = config.baseUrl ?? PREDICATE_BASE_URL
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  async screen(address: string, chainId?: number): Promise<ScreeningVerdict> {
    const unavailable = (e: unknown) =>
      new WalletError("screening.unavailable", `Predicate attestation failed: ${String(e)}`, {
        cause: e,
      })
    const response = await fetch(`${this.baseUrl}/v2/attestation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.config.apiKey ? { "x-api-key": this.config.apiKey } : {}),
      },
      body: JSON.stringify({
        verification_hash: this.config.verificationHash,
        from: address,
        chain: this.chainName(chainId),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((e: unknown) => {
      throw unavailable(e)
    })
    if (!response.ok) {
      throw new WalletError(
        "screening.unavailable",
        `Predicate attestation returned ${response.status}`,
      )
    }
    const body = (await response.json().catch((e: unknown) => {
      throw unavailable(e)
    })) as PredicateAttestationResponse
    return body.is_compliant ? { compliant: true } : { compliant: false, reason: body.reason }
  }

  /** A chain Predicate does not name is screened on the L1's: the policy is address-based. */
  private chainName(chainId: number | undefined): string {
    return (chainId !== undefined && PREDICATE_CHAINS[chainId]) || this.config.chain
  }
}

/** The page's verdicts per address and the chain it sends from; no chain is the build's L1. */
export type Screenings = Query<[address: string, chainId: number | undefined], ScreeningVerdict>

/**
 * One check per wallet and chain: a compliant address keeps its verdict for the page's life, a
 * blocked one for BLOCKED_TTL_MS, and a failure is read again on the next screen. The screen before
 * an exit asks again ({@link PageScreener.screenFresh}).
 */
export function screenings(query: QueryFactory, screener: AddressScreener): Screenings {
  return query<[address: string, chainId: number | undefined], ScreeningVerdict>("screening", {
    load: (address, chainId) => screener.screen(address, chainId),
    stale: BLOCKED_TTL_MS,
    final: (verdict) => verdict.compliant,
  })
}

/** A screener over the page's verdicts that can also ask Predicate again. */
export interface PageScreener extends AddressScreener {
  /**
   * Asks again past the verdict the page holds, and keeps the answer: the screen right before an
   * irreversible exit, since a policy can block an address the page cleared earlier.
   */
  screenFresh(address: string, chainId?: number): Promise<ScreeningVerdict>
}

/** Screens through the page's verdicts. */
export const screenerOf = (verdicts: Screenings): PageScreener => ({
  screen: (address, chainId) => verdicts(address.trim(), chainId).read(),
  screenFresh: (address, chainId) => {
    const entry = verdicts(address.trim(), chainId)
    entry.refresh()
    return entry.read()
  },
})
