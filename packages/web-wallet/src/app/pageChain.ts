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
  l1PublicClient,
  oxideEnvFor,
} from "../config/oxideTuple"
import {
  bridgeOfToken,
  currentTxAmountCap,
  oxideTokenImmutablesOf,
  portalDomain,
  teeSignerOfToken,
  tokenImmutables,
  txAmountCap,
} from "../features/token/oxideToken"
import type { PageChain } from "../session/pageChain"

const savings = () => import("../features/savings/savingsGateway")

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
    tokenImmutables: (portal) => tokenImmutables(l1PublicClient(config), portal),
    tokenImmutablesOf: (token) => oxideTokenImmutablesOf(token),
    txAmountCap: (portal) => txAmountCap(l1PublicClient(config), portal),
    currentTxAmountCap: () => currentTxAmountCap(),
    portalDomain: (portal) => portalDomain(portal),
    bridgeOfToken: (token) => bridgeOfToken(token),
    teeSignerOfToken: (token) => teeSignerOfToken(token),
    // Imported on first read: the gateway's graph stays out of what builds a page.
    skySavings: async () => (await savings()).getSkySavings(config),
    savingsTuple: async () => (await savings()).getSavingsTuple(config),
  }
}
