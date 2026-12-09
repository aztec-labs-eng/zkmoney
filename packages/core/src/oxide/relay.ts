import type { OxideEnvTuple } from "../types/index.js"

/**
 * Whether `deployment`'s L1 operations go through the relay, which runs a request as soon as it
 * sees it and holds no request for a condition: the deployment's entry carries a `relay` section.
 * A wallet on such a deployment publishes a deposit address's sweep only once it sees funds there.
 */
export function deploymentUsesRelay(deployment: Pick<OxideEnvTuple, "relay">): boolean {
  return deployment.relay != null
}
