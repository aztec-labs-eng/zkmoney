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
} from "@obsidion/sdk"
import { createPublicClient, http, type Hex, type PublicClient } from "viem"
import type { StoreKey } from "../platform/host"
import { NativeChonkProver, type NativeProve } from "../platform/nativeProver"
import {
  addNote,
  mobilePlatform,
  refuse,
  signUpPasskeys,
  stageAddNote,
} from "../platform/mobilePlatform"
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
}

/**
 * The wallet's PXE over the node the config profile names. It proves with the app's native prover,
 * or with bb.js in the page when the app has none. The profile passes the wallet's policy and the
 * node agrees with L1 before the PXE's data opens, encrypted with the app's store key.
 */
export async function bootWallet(
  config: EngineConfig,
  page: PageDeps,
  { prove, storeKey }: NativeDeps,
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
  const {
    pxe: { store, kind },
    saved,
  } = await openPageStores(identity.rollupAddress, await storeKey?.read())
  const linkOrigin = (config.linkOrigin ?? walletBaseUrl(network)).replace(/\/$/, "")
  const signUps = signUpPasskeys()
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
      nativeProver: prove !== undefined,
      signUps,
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
    engine.openWallet((contractService) =>
      ObsidionWallet.create(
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
          store,
          ...(prove && { proverOrOptions: new NativeChonkProver(prove, proverLog) }),
        },
        {
          chainInfo: {
            l1ChainId: identity.l1ChainId,
            rollupVersion: Number(identity.rollupVersion),
          },
          networkId: identity.rollupAddress,
          contractService,
          prover: heardTurns(engine.prover, page.payment),
          tokenImmutables: (token) => engine.chain.tokenImmutablesOf(token.toString()).read(),
        },
      ),
    )
    const wallet = await engine.wallet.ready()
    const { features: served, unread: featuresUnread } = await features
    // ponytail: the app buys nothing through a swap from Main yet, so Invest holds only the assets
    // deposited as themselves, such as ETH. An asset with a `base` joins once the app can buy it.
    const portals = profile.version.portals && {
      ...profile.version.portals,
      invest: profile.version.portals.invest?.filter((asset) => asset.base === undefined),
    }
    const held = new Set(portals?.invest?.map(({ id }) => id))
    const shared = mobilePage(
      engine,
      {
        assets: profile.version.assets ?? [],
        portals,
        holdings: profile.version.holdings,
        holdingCopy: profile.version.holdingCopy ?? {},
        invest: profile.version.invest?.filter((id) => held.has(id)),
        investCopy: profile.version.investCopy ?? {},
        pricesUrl: config.pricesUrl,
        marketUrl: config.marketUrl,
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
        signUps,
      },
      page,
    )
    // The engine stops a wallet to delete its data, and again when it lets the wallet go.
    let stopped: Promise<void> | undefined
    return {
      store: kind,
      rollupAddress: identity.rollupAddress,
      identity: unverified ? "node" : "l1",
      page: shared,
      blockNumber: () => node.getBlockNumber(),
      find: accounts.find,
      findByPhoneKey: accounts.findByPhoneKey,
      reopen: accounts.reopen,
      drawTag: accounts.drawTag,
      checkTag: accounts.checkTag,
      created: accounts.created,
      phoneKeySlot: accounts.phoneKeySlot,
      sealSecondKey: accounts.sealSecondKey,
      addNote: () => addNote(shared.database),
      noteAdd: (tag) => shared.database.write(async (w) => stageAddNote(w, tag)),
      stop: () => (stopped ??= wallet.pxe.stop().finally(() => saved.close())),
    }
  } catch (e) {
    // A store holds its files until it closes, and the next try opens them again.
    await bestEffort("unknown", store.close())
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
