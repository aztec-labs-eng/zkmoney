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

// SDK-free probe Lambda: no @aztec/*, no signing secret. Per issuer it discovers + fetches +
// fingerprints JWKs and triggers the ECS commit task when intended ≠ committed.
//
// Fail OPEN on divergence: the committed store guards the committer's write, not the probe's
// trigger — a redundant commit is zero-tx and lock-absorbed. Fail CLOSED only on a STORE_ERROR
// reading the committed row (triggering on an unreachable store = commit storm; the daily
// safety-net commit backstops a stale committed store).
//
// MAX_KEYS_PER_ISSUER mirrors the committer's per-issuer cap (>10 ⇒ anomaly).
const MAX_KEYS_PER_ISSUER = 10

const ISSUERS = [GOOGLE_OIDC_ISSUER, APPLE_OIDC_ISSUER]

// NETWORK_KEY keys every DynamoDB row + the lock, identical on probe and commit task. Not derived
// from a block hash — that needs a node client and would break the SDK-free guarantee.
function networkKey(): string {
  const key = process.env.NETWORK_KEY
  if (!key) throw new Error("NETWORK_KEY is not set")
  return key
}

// Metrics: no CloudWatch SDK dep — emit structured log lines (prefixed OIDC_PROBE_METRIC) that
// the IaC metric-filters match. Names: probe.heartbeat (liveness), probe.anomaly, probe.failure
// (store STORE_ERROR), commit.unconverged (a trigger fired).
const METRIC_TOKEN = "OIDC_PROBE_METRIC"

function emitMetric(metric: string, fields: Record<string, unknown> = {}): void {
  logger.log(
    `${METRIC_TOKEN} ${JSON.stringify({ metric, networkKey: process.env.NETWORK_KEY, ...fields })}`,
  )
}

// One issuer's full probe cycle. Independent of the other issuer: a throw or
// anomaly here never aborts the sibling. Returns true if a commit trigger was
// requested for this issuer.
async function probeIssuer(nk: string, issuer: string): Promise<boolean> {
  // 1. Discover + fetch. A throw OR an anomalous count is not an absence observation: emit an
  // anomaly metric, leave absence counters and trigger untouched.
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

  // 4. Confirmed removals: candidate removals past BOTH the consecutive-probe count AND the
  // min-elapsed grace — the dual gate rides out provider flaps.
  const minProbes = Number(process.env.REMOVAL_MIN_PROBES ?? 3)
  const minElapsed = Number(process.env.REMOVAL_MIN_ELAPSED_MS ?? 900_000)
  const confirmedRemovals = new Set(
    candidateRemovals.filter((id) => {
      const record = absenceMap[id]
      return record && record.count >= minProbes && now - record.firstAbsentAt >= minElapsed
    }),
  )

  // intended = committed ∪ additions − confirmedRemovals — a confirmed removal alone flips
  // intended ≠ committed, so it triggers even with no additions.
  const intended = [...committed.jwkIds.filter((id) => !confirmedRemovals.has(id)), ...additions]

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
