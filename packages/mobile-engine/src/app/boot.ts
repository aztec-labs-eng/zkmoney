import { createLogger } from "@aztec-labs/foundation/log"
import {
  assertProfilePolicy,
  createArtifactCatalog,
  FeaturesDocumentError,
  featuresUrlOf,
  fetchFeaturesDocument,
  parseNetwork,
  resolveWalletProfile,
  type Features,
} from "@obsidion/config-client"
import { l1ChainIdForNetwork } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  contractServiceFactory,
  openDatabase,
  readNodeIdentity,
  walletBaseUrl,
} from "@obsidion/front-core"
import {
  createClassArtifactResolver,
  createNode,
  NodeContractServiceStorage,
  ObsidionWallet,
  readPortalChainIdentity,
} from "@obsidion/sdk"
import { createPublicClient, http, type Hex, type PublicClient } from "viem"
import { mainnet, sepolia } from "viem/chains"
import { NativeChonkProver, type NativeProve } from "../platform/nativeProver"
import { openPxeStore } from "../platform/pxeStore"
import { openWalletStore } from "../platform/walletStore"
import { openAccounts, type PageDeps } from "./account"
import type { EngineConfig } from "./config"
import type { BootedWallet } from "./engine"
import { checkedIdentity } from "./identity"
import { predicateScreener } from "./recipients"

/**
 * For reads the boot or a sign-in waits on. The identity read is two requests in a row, each
 * tried twice: a silent RPC holds the boot for about 30 s, as a silent node does.
 */
const L1_REQUEST_TIMEOUT_MS = 7_500
const L1_RETRIES = 1
/** For log scans, which a public RPC answers slowly. */
const L1_SCAN_TIMEOUT_MS = 15_000

/** The features document beside the profile. One that can't be read turns every feature off. */
async function readFeatures(
  profileUrl: string,
  expected: Parameters<typeof fetchFeaturesDocument>[1]["expected"],
  log: ReturnType<typeof createLogger>,
): Promise<Features> {
  const url = featuresUrlOf(profileUrl)
  if (!url) return {}
  try {
    return (await fetchFeaturesDocument(url, { expected })).features
  } catch (e) {
    if (!(e instanceof FeaturesDocumentError)) throw e
    log.warn(`no features document (${e.code}): every feature is off`)
    return {}
  }
}

/**
 * The wallet's PXE over the node the config profile names. It proves with `prove`, the app's
 * native prover, or with bb.js in the page when the app has none. The profile passes the wallet's
 * policy and the node agrees with L1 before the PXE's data opens.
 */
export async function bootWallet(
  config: EngineConfig,
  page: PageDeps,
  prove?: NativeProve,
): Promise<BootedWallet> {
  const log = createLogger("mobile-engine:boot")
  const network = parseNetwork(config.network)
  const l1ChainId = l1ChainIdForNetwork(network)
  const screener = predicateScreener(config.predicate ?? {}, network)
  const { profileUrl } = config
  if (!profileUrl) throw new WalletError("config.invalid", "the build names no config profile")
  const profile = await resolveWalletProfile({
    profileUrl,
    expectedProfileId: config.expectedProfileId,
    network,
  })
  const oxide = assertProfilePolicy(profile, network)
  const features = readFeatures(
    profileUrl,
    { profileId: profile.profile.profileId, network: profile.profile.network },
    log,
  )
  const { portal } = oxide
  const node = createNode(profile.nodeUrl, config.nodeApiKey)
  const l1RpcUrl = config.l1RpcUrl ?? profile.version.l1RpcUrl
  const l1 = (options: Parameters<typeof http>[1]) =>
    createPublicClient({ transport: http(l1RpcUrl, { ...options, batch: true }) }) as PublicClient
  const quick = l1({ timeout: L1_REQUEST_TIMEOUT_MS, retryCount: L1_RETRIES })
  const ensChain = [mainnet, sepolia].find((chain) => chain.id === l1ChainId)
  const [fromL1, fromNode] = await Promise.allSettled([
    readPortalChainIdentity(quick, portal as Hex, l1ChainId),
    readNodeIdentity(node),
  ])
  const { identity, unverified } = checkedIdentity(fromL1, fromNode, {
    l1ChainId,
    profileRollupVersion: profile.profile.shared.rollupVersion,
  })
  if (unverified) log.warn(`no rollup identity from L1 (${unverified.call}): the node's stands in`)
  const artifacts = createArtifactCatalog({
    profileUrl,
    profileId: profile.profile.profileId,
    versionId: profile.versionId,
    expectedSha256: profile.version.artifactManifestSha256,
  })
  const contractService = contractServiceFactory({
    network,
    // An artifact memo for the page's life: every address comes from the profile at each boot.
    storage: new NodeContractServiceStorage(network),
    options: {
      source: "profile",
      config: profile.snapshot,
      resolveClassArtifact: createClassArtifactResolver(artifacts.resolvePin),
      listClassIds: artifacts.classIds,
      oxideEnvProfile: oxide,
    },
  })
  const { store, kind } = await openPxeStore(identity.rollupAddress)
  const saved = await openWalletStore(identity.rollupAddress).catch(async (e: unknown) => {
    await bestEffort("unknown", store.close())
    throw e
  })
  const proverLog = createLogger("pxe:prover")
  try {
    const wallet = await ObsidionWallet.create(
      node,
      { proverEnabled: true, l1ChainId },
      {
        loggers: { pxe: createLogger("pxe"), prover: proverLog },
        store,
        ...(prove && { proverOrOptions: new NativeChonkProver(prove, proverLog) }),
      },
      {
        chainInfo: { l1ChainId: identity.l1ChainId, rollupVersion: Number(identity.rollupVersion) },
        networkId: identity.rollupAddress,
        contractService,
        prover: page.prover,
      },
    )
    const accounts = openAccounts(
      {
        wallet,
        l1: quick,
        l1Scans: l1({ timeout: L1_SCAN_TIMEOUT_MS }),
        l1RpcUrl,
        nodeUrl: profile.nodeUrl,
        network,
        l1ChainId,
        rollupVersion: String(identity.rollupVersion),
        oxide,
        features: await features,
        linkOrigin: (config.linkOrigin ?? walletBaseUrl(network)).replace(/\/$/, ""),
        savings: { portals: profile.version.portals, holdings: profile.version.holdings },
        holdingCopy: profile.version.holdingCopy ?? {},
        saved: openDatabase(saved.backend),
        screener,
        ens: ensChain
          ? createPublicClient({
              chain: ensChain,
              transport: http(l1RpcUrl, { timeout: L1_REQUEST_TIMEOUT_MS, retryCount: L1_RETRIES }),
            })
          : null,
      },
      page,
    )
    // The engine stops a wallet to delete its data, and again when it lets the wallet go.
    let stopped: Promise<void> | undefined
    return {
      store: kind,
      rollupAddress: identity.rollupAddress,
      identity: unverified ? "node" : "l1",
      blockNumber: () => node.getBlockNumber(),
      feesAboveCap: () => wallet.sponsoredFeesAboveCap(),
      find: accounts.find,
      stop: () => (stopped ??= wallet.pxe.stop().finally(() => saved.close())),
    }
  } catch (e) {
    // A store holds its files until it closes, and the next try opens them again.
    await bestEffort("unknown", store.close())
    await bestEffort("unknown", saved.close())
    throw e
  }
}
