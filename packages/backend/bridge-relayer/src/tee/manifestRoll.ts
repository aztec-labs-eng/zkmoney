import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"

/**
 * Build the relayer's oxide env-profile override from env vars.
 *
 * Relayer deployments cut over between manifests (dev.json → staging.json)
 * independently of mobile releases, so the manifest selection is a
 * deployment-config concern: `OXIDE_ENV_REGISTRY_URL` + `OXIDE_VERSION`
 * override the `OXIDE_ENV_PROFILES` core constant when BOTH are set.
 * Exactly one set → throw: a half-configured override silently reading the
 * wrong manifest is worse than a crash. Neither set → undefined (constant
 * default applies).
 */
export function resolveOxideProfileOverride(
  env: Record<string, string | undefined> = process.env,
): OxideEnvProfile | undefined {
  const url = (env.OXIDE_ENV_REGISTRY_URL ?? "").trim()
  const version = (env.OXIDE_VERSION ?? "").trim()
  if (!url && !version) return undefined
  if (!url || !version) {
    throw new Error(
      "OXIDE_ENV_REGISTRY_URL and OXIDE_VERSION must be set together (or neither). " +
        `Got URL=${url ? "set" : "unset"}, VERSION=${version ? "set" : "unset"}.`,
    )
  }
  return { manifestUrl: url, version }
}

export type TupleChange = "none" | "reconnect" | "redeploy"

/**
 * Classify an applied tuple against the BOOT baseline.
 *
 * The baseline stays the boot tuple on purpose: BridgeService's L1 wiring
 * (portal, token, l2 bridge) and the remote signer's bridgeContext are baked
 * at boot and non-rebindable, so any portal/l2Token drift from boot is an
 * environment redeploy regardless of intermediate enclave reconnects.
 *
 *   - "redeploy":  portal or l2Token differs → drain queues + exit non-zero
 *                  (supervisor restarts and re-resolves the fresh tuple).
 *   - "reconnect": only the enclave moved (enclaveUrl/pcr0) → swap the
 *                  remote signer in place, same bridgeContext.
 *   - "none":      nothing the relayer cares about changed.
 *
 * Older-than-applied tuples never reach this function — the client's
 * monotonic-apply guard discards them (stale CloudFront edges can't flap us).
 */
export function classifyTupleChange(baseline: OxideEnvTuple, next: OxideEnvTuple): TupleChange {
  if (baseline.portal !== next.portal || baseline.l2Token !== next.l2Token) {
    return "redeploy"
  }
  if (baseline.enclaveUrl !== next.enclaveUrl || baseline.pcr0 !== next.pcr0) {
    return "reconnect"
  }
  return "none"
}
