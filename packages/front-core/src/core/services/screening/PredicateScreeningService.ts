import type { Query, QueryFactory } from "../../../engine/runtime/query"
import { WalletError } from "../../../engine/errors"
import { PREDICATE_CHAINS } from "./predicateChains"

const PREDICATE_BASE_URL = "https://api.predicate.io"
const DEFAULT_TIMEOUT_MS = 5_000
const BLOCKED_TTL_MS = 60_000

export interface PredicateScreeningConfig {
  apiKey?: string
  verificationHash: string
  chain: string
  baseUrl?: string
  timeoutMs?: number
}

export interface ScreeningReason {
  code: string
  message: string
}

export type ScreeningVerdict = { compliant: true } | { compliant: false; reason?: ScreeningReason }

export interface AddressScreener {
  screen(address: string, chainId?: number): Promise<ScreeningVerdict>
}

export const passThroughScreener: AddressScreener = {
  screen: () => Promise.resolve({ compliant: true }),
}

interface PredicateAttestationResponse {
  is_compliant: boolean
  reason?: ScreeningReason
}

export class PredicateScreeningService implements AddressScreener {
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(private readonly config: PredicateScreeningConfig) {
    this.baseUrl = config.baseUrl ?? PREDICATE_BASE_URL
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  async screen(address: string, chainId?: number): Promise<ScreeningVerdict> {
    const response = await fetch(`${this.baseUrl}/v2/attestation`, {
      method: "POST",
      headers: this.config.apiKey
        ? { "Content-Type": "application/json", "x-api-key": this.config.apiKey }
        : { "Content-Type": "text/plain" },
      body: JSON.stringify({
        verification_hash: this.config.verificationHash,
        from: address,
        chain: this.chainName(chainId),
      }),
      // eslint-disable-next-line local/timer-in-view -- ZKM-1989
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) {
      throw new WalletError(
        "screening.unavailable",
        `Predicate attestation returned ${response.status}`,
      )
    }
    const body = (await response.json()) as PredicateAttestationResponse
    return body.is_compliant ? { compliant: true } : { compliant: false, reason: body.reason }
  }

  private chainName(chainId: number | undefined): string {
    return (chainId !== undefined && PREDICATE_CHAINS[chainId]) || this.config.chain
  }
}

export type Screenings = Query<[address: string, chainId: number | undefined], ScreeningVerdict>

export function screenings(query: QueryFactory, screener: AddressScreener): Screenings {
  return query<[address: string, chainId: number | undefined], ScreeningVerdict>("screening", {
    load: (address, chainId) => screener.screen(address, chainId),
    stale: BLOCKED_TTL_MS,
    final: (verdict) => verdict.compliant,
  })
}

export const screenerOf = (verdicts: Screenings): AddressScreener => ({
  screen: (address, chainId) => verdicts(address.trim(), chainId).read(),
})
