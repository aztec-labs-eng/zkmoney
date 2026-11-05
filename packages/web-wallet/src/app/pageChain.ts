import type { WebWalletConfig } from "../config/env"
import {
  getDeploymentTable,
  getFeeTokenBridgeTuple,
  getManifestBridges,
  getManifestDeployments,
  getOtherManifestSources,
  getOxideDeployment,
  getOxideTuple,
  getPortalTuple,
  getRetiredRollupSources,
  getSipaDeploymentTable,
  invalidateOxideDeployment,
  oxideEnvFor,
} from "../config/oxideTuple"
import type { PageChain } from "../session/pageChain"

/** The page's reads over `config`. */
export function createPageChain(config: WebWalletConfig): PageChain {
  return {
    oxideTuple: () => getOxideTuple(config),
    oxideDeployment: () => getOxideDeployment(config),
    invalidateDeployment: () => invalidateOxideDeployment(),
    feeTokenBridgeTuple: () => getFeeTokenBridgeTuple(config),
    deploymentTable: (opts) => getDeploymentTable(config, opts),
    sipaDeploymentTable: (forwardingTable) => getSipaDeploymentTable(config, forwardingTable),
    retiredRollupSources: () => getRetiredRollupSources(config),
    otherManifestSources: () => getOtherManifestSources(config),
    manifestBridges: (opts) => getManifestBridges(config, opts),
    manifestDeployments: () => getManifestDeployments(config),
    portalTuple: (portal, expectedGitSha) => getPortalTuple(config, portal, expectedGitSha),
    oxideEnv: () => oxideEnvFor(config),
  }
}
