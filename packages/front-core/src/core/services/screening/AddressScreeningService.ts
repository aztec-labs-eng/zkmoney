/**
 * AddressScreeningService — client gate for Predicate L1-address compliance
 * screening.
 *
 * The user-supplied L1 (Ethereum) address (a withdrawal / bridge recipient) is
 * screened against Predicate's offchain compliance API before the wallet lets
 * the flow proceed. The screener calls Predicate DIRECTLY from the client: the
 * API key + managed-policy verification hash + chain are injected at deploy time
 * (`PREDICATE_*` in `@obsidion/core/constants`), never committed. Ported from the
 * oxide relayer's `PredicateScreener`
 * (yarn-project/atlatl-oxide/src/sanctions/predicate_screener.ts).
 *
 * Security note: a client that calls Predicate directly necessarily carries the
 * key in its runtime — treat it as a public-ish, scoped, rotatable credential,
 * not a secret. A backend proxy is the alternative if the key must stay hidden.
 *
 * Responsibilities:
 *   - cache each verdict per address until the attestation expiry, so a repeat
 *     entry of the same address does not re-hit the API;
 *   - apply a fail-open / fail-closed policy when Predicate is unreachable or
 *     times out (default: fail-closed — block, since this gates money movement);
 *   - stay a no-op when screening is unconfigured (missing key/hash/chain).
 */
import { validateEthereumAddress } from "src/utils/validate"
import { logger } from "src/utils/logger"

/** Shown to the user when a screened address is blocked. Exact copy is product-owned. */
export const SCREENING_BLOCKED_MESSAGE = "This address is associated with one or more blocked activities"

const PREDICATE_DEFAULT_BASE_URL = "https://api.predicate.io"
const DEFAULT_TIMEOUT_MS = 5_000

/**
 * Behavior when Predicate cannot be reached (network error, timeout, non-ok):
 *   - "closed" (default): treat the address as blocked. Safe for withdrawal /
 *     bridge recipients — an outage never lets an unscreened address through.
 *   - "open": treat the address as compliant. Prioritizes availability; use only
 *     where screening is advisory rather than a hard gate.
 */
export type ScreeningFailMode = "open" | "closed"

export interface AddressScreeningVerdict {
  compliant: boolean
  /** Unix ms the verdict is cached until. `0` for non-cached (disabled / failure) verdicts. */
  expiresAt: number
  /** Where the verdict came from — useful for diagnostics and tests. */
  source: "disabled" | "cache" | "attestation" | "fail-open" | "fail-closed"
}

export interface AddressScreeningConfig {
  /** Predicate `x-api-key`, injected at deploy time. Empty → screening disabled. */
  apiKey?: string
  /** Managed policy id sent as `verification_hash`; defines what counts as blocked. Empty → disabled. */
  verificationHash?: string
  /** Predicate chain name, e.g. `ethereum-mainnet`, sent as `chain`. Empty → disabled. */
  chain?: string
  /** Predicate API base. Default `https://api.predicate.io`. */
  baseUrl?: string
  /** Fail policy on Predicate unavailability. Default "closed". */
  failMode?: ScreeningFailMode
  /** Per-request timeout. Default 5s, matching the oxide screener. */
  timeoutMs?: number
  /** Injectable for tests. */
  fetchImpl?: typeof fetch
  /** Injectable clock (unix ms). */
  now?: () => number
}

/** Thrown by `assertCompliant` when an address is blocked. Carries the user-facing copy. */
export class AddressScreeningBlockedError extends Error {
  readonly code = "ADDRESS_SCREENING_BLOCKED"
  readonly address: string
  constructor(address: string) {
    super(SCREENING_BLOCKED_MESSAGE)
    this.name = "AddressScreeningBlockedError"
    this.address = address
  }
}

export function isAddressScreeningBlockedError(err: unknown): err is AddressScreeningBlockedError {
  return err instanceof AddressScreeningBlockedError
}

interface PredicateAttestation {
  is_compliant: boolean
  attestation: { expiration: number }
}

export class AddressScreeningService {
  private readonly apiKey: string
  private readonly verificationHash: string
  private readonly chain: string
  private readonly baseUrl: string
  private readonly failMode: ScreeningFailMode
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly cache = new Map<string, AddressScreeningVerdict>()

  constructor(config: AddressScreeningConfig = {}) {
    this.apiKey = config.apiKey ?? ""
    this.verificationHash = config.verificationHash ?? ""
    this.chain = config.chain ?? ""
    this.baseUrl = config.baseUrl || PREDICATE_DEFAULT_BASE_URL
    this.failMode = config.failMode ?? "closed"
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.now = config.now ?? Date.now
  }

  /** Screening is active only when the key, policy hash, and chain are all set. */
  isEnabled(): boolean {
    return this.apiKey.length > 0 && this.verificationHash.length > 0 && this.chain.length > 0
  }

  /**
   * Screen an L1 address. Never throws on a compliance verdict — returns it.
   * Throws only `TypeError` for a malformed address (callers validate first).
   */
  async screen(address: string): Promise<AddressScreeningVerdict> {
    if (!validateEthereumAddress(address)) {
      throw new TypeError(`AddressScreeningService: not an Ethereum address: ${address}`)
    }
    if (!this.isEnabled()) {
      return { compliant: true, expiresAt: 0, source: "disabled" }
    }

    const key = address.toLowerCase()
    const cached = this.cache.get(key)
    if (cached && cached.expiresAt > this.now()) {
      return { ...cached, source: "cache" }
    }

    try {
      const { compliant, expiresAt } = await this.attest(address)
      const verdict: AddressScreeningVerdict = { compliant, expiresAt, source: "attestation" }
      // Cache until the attestation expires.
      this.cache.set(key, verdict)
      return verdict
    } catch (err) {
      // Do NOT cache failures: a transient outage must self-heal on the next attempt.
      logger.warn("[AddressScreening] screen failed, applying fail-%s policy:", this.failMode, err)
      return this.failMode === "open"
        ? { compliant: true, expiresAt: 0, source: "fail-open" }
        : { compliant: false, expiresAt: 0, source: "fail-closed" }
    }
  }

  /** Block the flow when `address` is non-compliant. */
  async assertCompliant(address: string): Promise<void> {
    const { compliant } = await this.screen(address)
    if (!compliant) {
      throw new AddressScreeningBlockedError(address)
    }
  }

  private async attest(address: string): Promise<{ compliant: boolean; expiresAt: number }> {
    const response = await this.fetchImpl(`${this.baseUrl}/v2/attestation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": this.apiKey },
      body: JSON.stringify({
        verification_hash: this.verificationHash,
        from: address,
        chain: this.chain,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) {
      throw new Error(`Predicate attestation returned ${response.status}`)
    }
    const body = (await response.json()) as Partial<PredicateAttestation>
    if (typeof body.is_compliant !== "boolean" || typeof body.attestation?.expiration !== "number") {
      throw new Error("Predicate attestation returned a malformed body")
    }
    // Predicate reports the expiry in unix seconds.
    return { compliant: body.is_compliant, expiresAt: body.attestation.expiration * 1000 }
  }
}
