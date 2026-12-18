import { createLogger } from "@aztec-labs/foundation/log"
import {
  assertProfilePolicy,
  createArtifactCatalog,
  parseNetwork,
  resolveWalletProfile,
} from "@obsidion/config-client"
import { l1ChainIdForNetwork, Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  openPage,
  passThroughScreener,
  PredicateScreeningService,
  readNodeIdentity,
  walletBaseUrl,
  type AddressScreener,
} from "@obsidion/front-core/headless"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import {
  createClassArtifactResolver,
  createNode,
  ObsidionWallet,
  readPortalChainIdentity,
  type ObsidionWalletOptions,
} from "@obsidion/sdk"
import { createPublicClient, http, type Hex, type PublicClient } from "viem"
import type { StoreKey } from "../platform/host"
import { NativeChonkProver, type NativeProve } from "../platform/nativeProver"
import type { NativePxeHost } from "../platform/nativePxe"
import { mobilePlatform, refuse } from "../platform/mobilePlatform"
import { openPageStores } from "../platform/pageStores"
import { ticketKeys } from "../platform/ticketKeys"
import { openAccounts, type PageDeps } from "./account"
import type { EngineConfig } from "./config"
import { bootFeatures } from "./features"
import type { BootedWallet } from "./engine"
import { checkedIdentity } from "./identity"
import { heardTurns } from "./sendTurns"
import { mobilePage } from "./session"

/**
 * For reads the boot or a sign-in waits on. The identity read is two requests in a row, each
 * tried twice: a silent RPC holds the boot for about 30 s, as a silent node does.
 */
const L1_REQUEST_TIMEOUT_MS = 7_500
const L1_RETRIES = 1

/** What the app that hosts the page gives it. A plain browser gives nothing. */
export interface NativeDeps {
  /** The app's prover. Without it the page proves with bb.js. */
  prove?: NativeProve
  /** The key the page's stores are encrypted with. */
  storeKey?: StoreKey
  /**
   * The app's aztec-rs PXE. With it the page runs no PXE of its own and opens no PXE store
   * (internal-docs/mobile/native-pxe.md).
   */
  pxe?: NativePxeHost
}

/**
 * The wallet's PXE over the node the config profile names: the app's aztec-rs PXE when the app has
 * one, else the page's own, which proves with the app's native prover, or with bb.js in the page
 * when the app has none. The profile passes the wallet's policy and the node agrees with L1 before
 * the PXE's data opens, encrypted with the app's store key.
 */
export async function bootWallet(
  config: EngineConfig,
  page: PageDeps,
  { prove, storeKey, pxe: nativePxe }: NativeDeps,
): Promise<BootedWallet> {
  const log = createLogger("mobile-engine:boot")
  const network = parseNetwork(config.network)
  const l1ChainId = l1ChainIdForNetwork(network)
  const { profileUrl } = config
  if (!profileUrl) throw new WalletError("config.invalid", "the build names no config profile")
  // A host that gives no key fails closed: only a sandbox page may keep its data in the clear.
  if (!storeKey && network !== Network.SANDBOX)
    throw new WalletError("config.invalid", "the app gave the page no store key")
  const profile = await resolveWalletProfile({
    profileUrl,
    expectedProfileId: config.expectedProfileId,
    network,
  })
  const oxide = assertProfilePolicy(profile, network)
  // Read beside the node and L1 checks, so the requests overlap.
  const features = bootFeatures(
    { profileUrl, expected: { profileId: profile.profile.profileId, network } },
    (message) => log.warn(message),
  )
  const { portal } = oxide
  const node = createNode(profile.nodeUrl, config.nodeApiKey)
  const l1RpcUrl = config.l1RpcUrl ?? profile.version.l1RpcUrl
  const l1 = (options: Parameters<typeof http>[1]) =>
    createPublicClient({ transport: http(l1RpcUrl, { ...options, batch: true }) }) as PublicClient
  const quick = l1({ timeout: L1_REQUEST_TIMEOUT_MS, retryCount: L1_RETRIES })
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
  const { pxe: pxeStore, saved } = await openPageStores(
    identity.rollupAddress,
    await storeKey?.read(),
    !nativePxe,
  )
  const linkOrigin = (config.linkOrigin ?? walletBaseUrl(network)).replace(/\/$/, "")
  const engine = openPage(
    mobilePlatform({
      network,
      databaseBackend: saved.backend,
      visible: page.visible,
      pace: page.pace,
      now: page.now,
      linkOrigin,
      usage: page.usage,
      origin: page.origin,
    }),
    {
      network,
      oxideProfile: oxide,
      l1ChainId,
      l1Chain: l1ChainFor(l1ChainId),
      l1RpcUrl,
      nodeUrl: profile.nodeUrl,
      ...(config.nodeApiKey && { nodeApiKey: config.nodeApiKey }),
      ...(profile.snapshot.contracts.claimFpc && {
        claimFpcAddress: profile.snapshot.contracts.claimFpc.address,
      }),
      rpId: page.rpId,
      accountServiceUrl: profile.version.accountServiceUrl,
      accountServiceTestMode: network === Network.SANDBOX,
      // The live profile's portal, which the page's Reload check compares with the one it booted on.
      liveProfilePortal: async () =>
        assertProfilePolicy(
          await resolveWalletProfile({
            profileUrl,
            expectedProfileId: config.expectedProfileId,
            network,
          }),
          network,
        ).portal,
      contractServiceOptions: {
        source: "profile",
        config: profile.snapshot,
        resolveClassArtifact: createClassArtifactResolver(artifacts.resolvePin),
        listClassIds: artifacts.classIds,
        oxideEnvProfile: oxide,
      },
    },
  )
  const proverLog = createLogger("pxe:prover")
  try {
    // Read before the wallet starts, so a failed read leaves no PXE running.
    const keys = ticketKeys(engine.database)
    await keys.load()
    engine.openWallet(async (contractService) => {
      const chainInfo = {
        l1ChainId: identity.l1ChainId,
        rollupVersion: Number(identity.rollupVersion),
      }
      const walletOptions: ObsidionWalletOptions = {
        chainInfo,
        contractService,
        prover: heardTurns(engine.prover, page.payment),
        tokenImmutables: (token) => engine.chain.tokenImmutablesOf(token.toString()).read(),
      }
      if (nativePxe) {
        const pxe = await nativePxe.open({
          nodeUrl: profile.nodeUrl,
          ...(config.nodeApiKey && { nodeApiKey: config.nodeApiKey }),
          ...chainInfo,
          rollupAddress: identity.rollupAddress,
          proverEnabled: true,
        })
        return ObsidionWallet.createWithPXE(
          pxe.asPxe(),
          node,
          identity.rollupAddress,
          walletOptions,
        )
      }
      return ObsidionWallet.create(
        node,
        {
          proverEnabled: true,
          l1ChainId,
          concurrentContractSyncEnabled: true,
          streamChonkSteps: true,
          // A first sync's single sync_state run over every tagged log outgrows iOS's per-page memory
          // limit; paging keeps each run small (internal-docs/conventions/dependency-patches.md).
          maxTaggedLogsPerSync: 64,
        },
        {
          loggers: { pxe: createLogger("pxe"), prover: proverLog },
          store: pxeStore!.store,
          ...(prove && { proverOrOptions: new NativeChonkProver(prove, proverLog) }),
        },
        { ...walletOptions, networkId: identity.rollupAddress },
      )
    })
    const wallet = await engine.wallet.ready()
    const { features: served, unread: featuresUnread } = await features
    const shared = mobilePage(
      engine,
      {
        assets: profile.version.assets ?? [],
        portals: profile.version.portals,
        holdings: profile.version.holdings,
        holdingCopy: profile.version.holdingCopy ?? {},
        invest: profile.version.invest,
        features: served,
        featuresUnread,
      },
      profile.profile.shared.rollupVersion,
      node,
      screenerFor(config.predicate, network),
      keys,
    )
    const accounts = openAccounts(
      {
        wallet,
        l1: quick,
        l1RpcUrl,
        nodeUrl: profile.nodeUrl,
        network,
        l1ChainId,
        rollupVersion: String(identity.rollupVersion),
        linkOrigin,
        sourceRollups: profile.sourceRollups,
        xmtpEnv: profile.profile.shared.xmtpEnv,
        page: shared,
      },
      page,
    )
    // The engine stops a wallet to delete its data, and again when it lets the wallet go.
    let stopped: Promise<void> | undefined
    return {
      store: pxeStore?.kind ?? "native",
      rollupAddress: identity.rollupAddress,
      identity: unverified ? "node" : "l1",
      page: shared,
      blockNumber: () => node.getBlockNumber(),
      find: accounts.find,
      reopen: accounts.reopen,
      drawTag: accounts.drawTag,
      created: accounts.created,
      stop: () => (stopped ??= wallet.pxe.stop().finally(() => saved.close())),
    }
  } catch (e) {
    // A store holds its files until it closes, and the next try opens them again.
    if (pxeStore) await bestEffort("unknown", pxeStore.store.close())
    await bestEffort("unknown", saved.close())
    throw e
  }
}

/**
 * As the web wallet's: a build with no screening passes every address, except on mainnet, where
 * the relayer would refuse to pay a blocked recipient a burn already taken.
 */
function screenerFor(predicate: EngineConfig["predicate"], network: Network): AddressScreener {
  if (predicate) return new PredicateScreeningService(predicate)
  return network === Network.MAINNET
    ? { screen: refuse("withdrawal screening") }
    : passThroughScreener
}
