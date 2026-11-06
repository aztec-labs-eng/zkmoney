import { createPublicClient } from "viem"
import { webBroadcasterArtifact, type WebClassArtifactResolver } from "../config/classArtifacts"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../config/env"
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
import { withdrawalReads } from "../features/withdraw/executorReads"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const savings = () => import("../features/savings/savingsGateway")

/** The page's reads over `config`, and the profile's class catalog `resolve`. */
export function createPageChain(config: WebWalletConfig, resolve?: WebClassArtifactResolver) {
  return {
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    oxideTuple: () => getOxideTuple(config),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    oxideDeployment: () => getOxideDeployment(config),
    invalidateDeployment: () => invalidateOxideDeployment(),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    feeTokenBridgeTuple: () => getFeeTokenBridgeTuple(config),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    deploymentTable: (opts) => getDeploymentTable(config, opts),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    sipaDeploymentTable: (forwardingTable) => getSipaDeploymentTable(config, forwardingTable),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    retiredRollupSources: () => getRetiredRollupSources(config),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    otherManifestSources: () => getOtherManifestSources(config),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    manifestBridges: (opts) => getManifestBridges(config, opts),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    manifestDeployments: () => getManifestDeployments(config),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    portalTuple: (portal, expectedGitSha) => getPortalTuple(config, portal, expectedGitSha),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    oxideEnv: () => oxideEnvFor(config),
    tokenImmutables: (portal) => tokenImmutables(config, portal),
    tokenImmutablesOf: (token) => oxideTokenImmutablesOf(config, token),
    txAmountCap: (portal) => txAmountCap(l1PublicClient(config), portal),
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    currentTxAmountCap: () => currentTxAmountCap(config),
    portalDomain: (portal) => portalDomain(config, portal),
    bridgeOfToken: (token) => bridgeOfToken(config, token),
    teeSignerOfToken: (token) => teeSignerOfToken(config, token),
    ...withdrawalReads(() => l1PublicClient(config)),
    // Loaded on first read, so building the reads loads no Savings code.
    skySavings: async () => (await savings()).getSkySavings(config),
    savingsTuple: async () => (await savings()).getSavingsTuple(config),
    broadcasterArtifact: webBroadcasterArtifact(resolve),
    ensClient: () => {
      const chain = l1ChainFor(config.l1ChainId)
      if (!chain.contracts?.ensUniversalResolver) return null
      return createPublicClient({ chain, transport: l1Transport(config) })
    },
  } satisfies PageChain
}
