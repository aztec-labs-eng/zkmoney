import { Network } from "@obsidion/core/constants"
import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  fetchJwks,
  fingerprint,
  resolveJwksUri,
} from "@obsidion/oidc-jwks"
import { getCommitted } from "../stores/committedStore.js"
import { bumpAbsence, getAbsence, resetAbsence } from "../stores/probeStateStore.js"
import { NETWORK } from "../utils/constants.js"
import { logger } from "../utils/logger.js"
import { triggerCommit } from "./triggerCommit.js"

// SDK-free probe Lambda (R7): no @aztec/*, no signing secret. Per issuer it
// OIDC-discovers + fetches + fingerprints, updates absence counters, computes
// the intended on-chain set, and triggers the heavy ECS commit task ONLY when
// intended ≠ committed (or no committed fingerprint yet) — failing OPEN.
//
// Fail-open rationale (DESIGN trigger-suppression fix): the committed store
// protects the committer's *write*, not the probe's *trigger*. A redundant
// commit is zero-tx and lock-absorbed, so the probe triggers on any divergence
// and never silently trusts the committed store as ground truth. The one
// exception is a STORE_ERROR on the committed read (store unreachable): there we
// fail CLOSED — triggering on an unreachable store would be a commit storm, and
// the non-optional daily safety-net commit is the backstop for a genuinely
// stale committed store.
//
// MAX_KEYS is the same per-issuer cap the committer enforces (>10 ⇒ anomaly).
const MAX_KEYS_PER_ISSUER = 10

const ISSUERS = [GOOGLE_OIDC_ISSUER, APPLE_OIDC_ISSUER]

// Removal-grace defaults (R15). A candidate removal is only "confirmed" once it
// has been absent for ≥ N consecutive probes AND ≥ minElapsedMs since first
// seen absent — protecting against transient provider flaps.
function removalMinProbes(): number {
  return Number(process.env.REMOVAL_MIN_PROBES ?? 3)
}

function removalMinElapsedMs(): number {
  return Number(process.env.REMOVAL_MIN_ELAPSED_MS ?? 900_000)
}

// NETWORK_KEY (tier/network slug) keys every DynamoDB row + the lock, set
// identically on the probe and commit task. NOT derived from getBlock(1).hash()
// — that needs an Aztec node client and would break the SDK-free guarantee.
function networkKey(): string {
  const key = process.env.NETWORK_KEY
  if (!key) throw new Error("NETWORK_KEY is not set")
  return key
}

// --- CloudWatch-style metrics ---------------------------------------------
//
// @aws-sdk/client-cloudwatch is NOT a dependency (and the prompt forbids adding
// one), so metrics are emitted as structured log lines the IaC metric-filter
// matches (Unit 7 wires the matching alarms off these). Each line is a single
// JSON object prefixed with a stable token.
//
// METRIC_TOKEN = "OIDC_PROBE_METRIC". Metric names:
//  - probe.heartbeat        : every run (missing-data alarm ⇒ dead Lambda)
//  - probe.anomaly          : a discovery/fetch anomaly for an issuer
//  - probe.failure          : a store-read STORE_ERROR (probe-failure alert)
//  - commit.unconverged     : a trigger fired (intended ≠ committed) — the
//                             "unconverged duration / age" signal so a
//                             never-converging committer is detectable.
const METRIC_TOKEN = "OIDC_PROBE_METRIC"

function emitMetric(metric: string, fields: Record<string, unknown> = {}): void {
  logger.log(`${METRIC_TOKEN} ${JSON.stringify({ metric, networkKey: process.env.NETWORK_KEY, ...fields })}`)
}

// One issuer's full probe cycle. Independent of the other issuer: a throw or
// anomaly here never aborts the sibling. Returns true if a commit trigger was
// requested for this issuer.
async function probeIssuer(nk: string, issuer: string): Promise<boolean> {
  // 1. Discover + fetch. Any throw OR an anomalous count is NOT an absence
  // observation (A4): emit an anomaly metric and do NOT touch absence counters
  // or trigger.
  let fetchedIds: string[]
  try {
    const jwksUri = await resolveJwksUri(issuer)
    const fetched = await fetchJwks(jwksUri)
    const count = fetched.length
    if (count === 0 || count > MAX_KEYS_PER_ISSUER) {
      emitMetric("probe.anomaly", { issuer, reason: count === 0 ? "empty" : "too_many", count })
      return false
    }
    fetchedIds = fetched.map((k) => k.jwk_id)
  } catch (error) {
    emitMetric("probe.anomaly", { issuer, reason: "fetch_error", error: String(error) })
    return false
  }

  // 2. Read the committed baseline (the SAME baseline the committer uses).
  const committedResult = await getCommitted(nk, issuer)

  // STORE_ERROR ⇒ fail CLOSED: do NOT trigger (avoid a commit storm), emit a
  // probe-failure alert. Distinct from ok(null) below.
  if (committedResult.isErr()) {
    emitMetric("probe.failure", { issuer, error: committedResult.error.message })
    return false
  }

  const committed = committedResult.value

  // Cold start (no committed item yet) ⇒ trigger (fail open). Nothing to diff
  // and no absence accounting to do until there's a baseline.
  if (committed === null) {
    emitMetric("commit.unconverged", { issuer, reason: "cold_start" })
    await triggerCommit()
    return true
  }

  // 3. Update absence counters against the committed baseline.
  const fetchedSet = new Set(fetchedIds)
  const committedSet = new Set(committed.jwkIds)
  const additions = fetchedIds.filter((id) => !committedSet.has(id))
  const candidateRemovals = committed.jwkIds.filter((id) => !fetchedSet.has(id))

  // A previously-absent key that is present again resets to zero (flap, not
  // removal). Compute reappearances against the current absence map.
  const absenceResult = await getAbsence(nk, issuer)
  if (absenceResult.isErr()) {
    emitMetric("probe.failure", { issuer, error: absenceResult.error.message })
    return false
  }
  const reappeared = Object.keys(absenceResult.value).filter((id) => fetchedSet.has(id))
  if (reappeared.length > 0) {
    const reset = await resetAbsence(nk, issuer, reappeared)
    if (reset.isErr()) {
      emitMetric("probe.failure", { issuer, error: reset.error.message })
      return false
    }
  }

  // Bump the consecutive-absence counter for each candidate removal. The
  // returned map is the post-bump state we evaluate the threshold against.
  // Capture one clock for this run so the firstAbsentAt written by bumpAbsence
  // and the min-elapsed gate below use the same instant.
  const now = Date.now()
  let absenceMap = absenceResult.value
  if (candidateRemovals.length > 0) {
    const bumped = await bumpAbsence(nk, issuer, candidateRemovals, now)
    if (bumped.isErr()) {
      emitMetric("probe.failure", { issuer, error: bumped.error.message })
      return false
    }
    absenceMap = bumped.value
  }

  // 4. Confirmed removals: candidate removals past BOTH the consecutive-probe
  // count AND the min-elapsed grace.
  const minProbes = removalMinProbes()
  const minElapsed = removalMinElapsedMs()
  const confirmedRemovals = new Set(
    candidateRemovals.filter((id) => {
      const record = absenceMap[id]
      return record && record.count >= minProbes && now - record.firstAbsentAt >= minElapsed
    }),
  )

  // intended = committed ∪ additions − confirmedRemovals. A held removal that
  // reaches the threshold therefore makes intended ≠ committed and triggers
  // (A2) even with no additions.
  const intended = [
    ...committed.jwkIds.filter((id) => !confirmedRemovals.has(id)),
    ...additions,
  ]

  if (fingerprint(intended) !== committed.fingerprint) {
    emitMetric("commit.unconverged", {
      issuer,
      additions: additions.length,
      confirmedRemovals: confirmedRemovals.size,
    })
    await triggerCommit()
    return true
  }

  return false
}

// Lambda entrypoint. Probes both issuers independently and always emits a
// liveness heartbeat (missing-data alarm ⇒ dead Lambda).
export async function handler(): Promise<void> {
  // Sandbox: no fetch, no store, no trigger.
  if (NETWORK === Network.SANDBOX) {
    logger.log("NETWORK=sandbox — probe has no work. Returning.")
    return
  }

  const nk = networkKey()

  for (const issuer of ISSUERS) {
    try {
      await probeIssuer(nk, issuer)
    } catch (error) {
      // A bug or unexpected throw in one issuer must not sink the other or the
      // heartbeat. (Discovery/fetch/store paths handle their own errors above;
      // this is a backstop.)
      logger.error(`probe failed for ${issuer}:`, error)
      emitMetric("probe.failure", { issuer, error: String(error) })
    }
  }

  emitMetric("probe.heartbeat")
}
