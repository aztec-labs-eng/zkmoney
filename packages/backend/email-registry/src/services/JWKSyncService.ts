import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
import RegistryStore from "../registryStore.js"
import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  fetchJwks,
  fingerprint,
  resolveJwksUri,
  type DerivedJwk,
} from "@obsidion/oidc-jwks"
import { logger } from "../utils/logger.js"
import { getCommitted, putCommitted, type CommittedEntry } from "../stores/committedStore.js"
import {
  bumpAbsence,
  clearOnCommit,
  getAbsence,
  resetAbsence,
  type AbsenceMap,
} from "../stores/probeStateStore.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

// On-chain cap; mirrors OidcKeyRegistryServer.padJwkIds. A fetch exceeding it is
// an anomaly (skip + alert), never a partial commit.
const MAX_KEYS_PER_ISSUER = 10

// Remove-safe grace (R15): a candidate removal is dropped only once it has been
// absent for N consecutive observations AND minElapsedMs since first absence AND
// is also absent in the current fresh fetch. Defaults; configurable per run.
const DEFAULT_ABSENCE_THRESHOLD = 3
const DEFAULT_MIN_ELAPSED_MS = 15 * 60 * 1000

const ISSUERS = [GOOGLE_OIDC_ISSUER, APPLE_OIDC_ISSUER]

export type IssuerSyncOutcome = {
  issuer: string
  // jwk_ids (lowercase 0x-hex) added to / removed from the committed set this run.
  added: string[]
  removed: string[]
  // True when the issuer was skipped (anomaly or unreachable baseline); no
  // committed/absence state was touched for it.
  skipped: boolean
  // True when an on-chain set_issuer_jwks tx was sent (false on no-op / backfill).
  committed: boolean
  // Human-readable anomaly/skip reasons; non-empty implies an alert should fire.
  alerts: string[]
}

export type JwkSyncResult = {
  issuers: IssuerSyncOutcome[]
  // Convenience rollups for the caller's log line + alert gate.
  added: string[]
  removed: string[]
  alerts: string[]
}

export type JwkSyncConfig = {
  absenceThreshold?: number
  minElapsedMs?: number
  // Injected clock for deterministic remove-safe tests.
  now?: () => number
}

export class JWKSyncService {
  private emailRegistryServer: OidcKeyRegistryServer
  private networkKey: string
  private absenceThreshold: number
  private minElapsedMs: number
  private now: () => number

  // networkKey is the DynamoDB row key (NETWORK_KEY env, identical on probe +
  // commit task) — NOT the block-hash networkId, which keys only the legacy
  // Postgres mirror.
  constructor(
    emailRegistryServer: OidcKeyRegistryServer,
    networkKey: string,
    config: JwkSyncConfig = {},
  ) {
    this.emailRegistryServer = emailRegistryServer
    this.networkKey = networkKey
    this.absenceThreshold = config.absenceThreshold ?? DEFAULT_ABSENCE_THRESHOLD
    this.minElapsedMs = config.minElapsedMs ?? DEFAULT_MIN_ELAPSED_MS
    this.now = config.now ?? (() => Date.now())
  }

  // Process Google and Apple independently: one issuer's anomaly never aborts the
  // other (no flatten, no Promise.all-abort). Each issuer is change-gated against
  // the DynamoDB committed store, fail-closed on anomalies, applying
  // add-fast/remove-safe.
  public async syncJwkKeys(options?: SendInteractionOptions): Promise<JwkSyncResult> {
    const issuers: IssuerSyncOutcome[] = []
    for (const issuer of ISSUERS) {
      issuers.push(await this.syncIssuer(issuer, options))
    }
    return {
      issuers,
      added: issuers.flatMap((o) => o.added),
      removed: issuers.flatMap((o) => o.removed),
      alerts: issuers.flatMap((o) => o.alerts),
    }
  }

  private async syncIssuer(
    issuer: string,
    options?: SendInteractionOptions,
  ): Promise<IssuerSyncOutcome> {
    const outcome: IssuerSyncOutcome = {
      issuer,
      added: [],
      removed: [],
      skipped: false,
      committed: false,
      alerts: [],
    }
    const skip = (reason: string): IssuerSyncOutcome => {
      logger.warn(`JWK sync: skipping ${issuer} — ${reason}`)
      outcome.skipped = true
      outcome.alerts.push(`${issuer}: ${reason}`)
      return outcome
    }

    // 1. Discover + fetch. Any throw, empty set, or oversized set is an anomaly:
    // skip this issuer, leave its committed/absence state untouched, alert.
    let fetched: DerivedJwk[]
    try {
      const jwksUri = await resolveJwksUri(issuer)
      fetched = await fetchJwks(jwksUri)
    } catch (err) {
      return skip(`fetch failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (fetched.length === 0) {
      return skip("fetched 0 keys (empty/degraded response)")
    }
    if (fetched.length > MAX_KEYS_PER_ISSUER) {
      return skip(`fetched ${fetched.length} keys > MAX_KEYS_PER_ISSUER (${MAX_KEYS_PER_ISSUER})`)
    }

    const fetchedIds = normalizeIds(fetched.map((k) => k.jwk_id))
    const fetchedSet = new Set(fetchedIds)

    // 2. Baseline = the DynamoDB committed store (single baseline, revised B4).
    // A store-unreachable read is "unknown" — skip + alert, never guess.
    const committedResult = await getCommitted(this.networkKey, issuer)
    if (committedResult.isErr()) {
      return skip(`committed store unreachable: ${committedResult.error.message}`)
    }
    const committed: CommittedEntry | null = committedResult.value
    const committedIds = committed ? normalizeIds(committed.jwkIds) : []
    const committedSet = new Set(committedIds)

    // additions: present now, not in baseline → applied immediately (add-fast).
    const additions = fetchedIds.filter((id) => !committedSet.has(id))
    // candidate removals: in baseline, absent from fresh fetch → held under
    // remove-safe until confirmed.
    const candidateRemovals = committedIds.filter((id) => !fetchedSet.has(id))

    // 3. Advance absence counters (Phase 1: the commit task is the sole writer).
    // Reset any previously-absent key now present again (a flap, not a removal),
    // then bump this run's candidate removals.
    const absenceResult = await getAbsence(this.networkKey, issuer)
    if (absenceResult.isErr()) {
      return skip(`probe-state store unreachable: ${absenceResult.error.message}`)
    }
    const previouslyAbsent = Object.keys(absenceResult.value)
    const reappeared = previouslyAbsent.filter((id) => fetchedSet.has(id))

    let absence: AbsenceMap = absenceResult.value
    if (reappeared.length > 0) {
      const reset = await resetAbsence(this.networkKey, issuer, reappeared)
      if (reset.isErr()) return skip(`reset absence failed: ${reset.error.message}`)
      absence = reset.value
    }
    if (candidateRemovals.length > 0) {
      const bumped = await bumpAbsence(this.networkKey, issuer, candidateRemovals, this.now())
      if (bumped.isErr()) return skip(`bump absence failed: ${bumped.error.message}`)
      absence = bumped.value
    }

    // A candidate is confirmed-removed only if it has aged past BOTH gates AND is
    // absent in this fresh fetch — a stale/tampered counter can never drop a key
    // the provider is still serving.
    const now = this.now()
    const confirmedRemovals = candidateRemovals.filter((id) => {
      const record = absence[id]
      if (!record) return false
      return (
        record.count >= this.absenceThreshold &&
        now - record.firstAbsentAt >= this.minElapsedMs &&
        !fetchedSet.has(id)
      )
    })
    const confirmedRemovalSet = new Set(confirmedRemovals)

    // intended = committed ∪ additions − confirmedRemovals. Never empty.
    const intendedIds = normalizeIds([
      ...committedIds.filter((id) => !confirmedRemovalSet.has(id)),
      ...additions,
    ])
    if (intendedIds.length === 0) {
      return skip("intended set is empty — refusing to invalidate all keys")
    }
    const intendedFingerprint = fingerprint(intendedIds)

    outcome.added = additions
    outcome.removed = confirmedRemovals

    // 4. Change gate. If the committed fingerprint already matches the intended
    // set there is nothing to do — no tx, no generation bump, no fee.
    if (committed && committed.fingerprint === intendedFingerprint) {
      logger.log(`JWK sync: ${issuer} unchanged (fingerprint ${intendedFingerprint.slice(0, 12)})`)
      return outcome
    }

    // Idempotent backfill (C2): the intended set already equals the committed id
    // set but the stored fingerprint is missing/stale (a prior crash after
    // on-chain confirm but before the fingerprint write). Persist the fingerprint,
    // send zero txs.
    if (
      sameSet(intendedIds, committedIds) &&
      additions.length === 0 &&
      confirmedRemovals.length === 0
    ) {
      logger.log(`JWK sync: ${issuer} idempotent backfill — persisting fingerprint, 0 txs`)
      await this.persistCommitted(issuer, intendedIds, intendedFingerprint, outcome)
      return outcome
    }

    // 5. On-chain write (PasswordFPC — R6), await confirm, THEN persist the
    // committed fingerprint + clear absence (R5, per issuer, never batched). A
    // crash before persist self-heals via the backfill path above on the next
    // run. setIssuerJwks re-throws on failure → propagates so the caller alerts.
    logger.log(
      `JWK sync: ${issuer} committing ${intendedIds.length} keys ` +
        `(+${additions.length} -${confirmedRemovals.length})`,
    )
    await this.emailRegistryServer.setIssuerJwks(
      issuer,
      intendedIds.map((id) => BigInt(id)),
      options,
    )
    outcome.committed = true
    await this.persistCommitted(issuer, intendedIds, intendedFingerprint, outcome)

    return outcome
  }

  // Post-confirm bookkeeping: committed store (the baseline), absence clear, and
  // the Postgres debug mirror. Only the committed-store write is load-bearing for
  // the next run's decision; mirror failures are logged, never fatal.
  private async persistCommitted(
    issuer: string,
    intendedIds: string[],
    intendedFingerprint: string,
    outcome: IssuerSyncOutcome,
  ): Promise<void> {
    const put = await putCommitted(this.networkKey, issuer, intendedIds, intendedFingerprint)
    if (put.isErr()) {
      // The on-chain write already landed; a failed committed write only costs a
      // redundant zero-tx backfill next run. Alert but don't throw.
      outcome.alerts.push(`${issuer}: committed store write failed: ${put.error.message}`)
      logger.error(`JWK sync: ${issuer} putCommitted failed — will backfill next run`, put.error)
    }
    const cleared = await clearOnCommit(this.networkKey, issuer)
    if (cleared.isErr()) {
      logger.error(`JWK sync: ${issuer} clearOnCommit failed`, cleared.error)
    }
    await this.mirrorPostgres(outcome.added, outcome.removed)
  }

  // Opportunistic Postgres mirror — a human/debug cache, NOT part of the commit
  // decision (revised B4). Keyed by the block-hash networkId, flattened across
  // issuers (its existing schema). Failures are logged, never fatal.
  private async mirrorPostgres(added: string[], removed: string[]): Promise<void> {
    for (const id of added) {
      const res = await RegistryStore.addJwkId(BigInt(id), this.emailRegistryServer.networkId)
      if (res.isErr()) logger.error("JWK sync: Postgres mirror add failed", res.error)
    }
    for (const id of removed) {
      const res = await RegistryStore.removeJwkId(BigInt(id), this.emailRegistryServer.networkId)
      if (res.isErr()) logger.error("JWK sync: Postgres mirror remove failed", res.error)
    }
  }
}

// Lowercase + dedupe + sort so id-set comparisons and fingerprints are canonical
// regardless of source ordering/casing.
function normalizeIds(ids: string[]): string[] {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort()
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  return a.every((id) => setB.has(id))
}
