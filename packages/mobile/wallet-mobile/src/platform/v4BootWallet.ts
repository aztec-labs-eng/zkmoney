/**
 * v4 boot-wallet create path (dual-stack U5). When the canonical generation is
 * stack:"v4", the app's LIVE wallet must come from the frozen sdk snapshot —
 * front-core's own runtime imports are the v5 stack, whose node client
 * speaks `aztec_*` RPC and can't handshake a 4.3.0 `node_*` node. Everything
 * version-sensitive here (node client, PXE config, wallet classes) imports via
 * @obsidion/sdk-mobile-v4, which the Metro resolver routes into the v4 physical
 * install (generations/v4/node_modules).
 *
 * The casts are the version seam: the injected prover/store/simulator/logger
 * instances are built against v5 interfaces and duck-type into the 4.3.0
 * ones (the compiled native runtime's noir rev IS the v4.3.0 build). A real
 * interface divergence surfaces as a loud runtime failure at PXE init, not a
 * silent wrong-version proof.
 */
import { createLogger } from "@aztec/foundation/log"
// The ContractService class front-core is statically bound to (v5 sdk).
// Distinct class + singleton from the v4 snapshot's ContractService below; we
// point its singleton at the v4 instance so front-core serves v4 artifacts.
import { ContractService as FrontCoreContractService } from "@obsidion/sdk"
import {
  registerGenerationArtifact,
  setPaylinkServiceFactory,
  setTokenServiceFactory,
} from "@obsidion/front-core"
import type { IPendingTxStore, MasterKeyProvider, ObsidionWallet } from "@obsidion/sdk"
import { l1ChainIdForNetwork } from "@obsidion/core/constants"
import type { NetworkType } from "@obsidion/core/types"
import { MobileContractServiceStorage } from "./adapters"
import { wrapWithV4PointRehome } from "./wrapWithV4PointRehome"

// The v4 SIPABroadcaster artifact lives only in the frozen v4 snapshot, which
// only the mobile workspace can reach. Registered as inert data into front-core's
// generation-artifact registry; front-core's loader picks it on a v4 device.
import sipaBroadcasterV4 from "../../../generations/v4/contracts/src/artifacts/target/sipa_broadcaster_contract/sipa_broadcaster_contract-SIPABroadcaster.json"

// The v4 sdk snapshot is required inside createV4BootWallet (below), never at
// module load — so v5-canonical boots without evaluating the frozen v4 tree.
// Sync require (not import()) avoids Expo 55/RN 0.83 Metro async-chunk HMR
// crashes; evaluation still only happens when this function runs.

export interface V4BootWalletArgs {
  nodeUrl: string
  /** Generation×network-prefixed PXE store namespace (generationStorePrefix). */
  dataDirectory: string
  isTestAccount: boolean
  prover: unknown
  store: unknown
  simulator: unknown
  pendingTxStore: IPendingTxStore
  masterKeyProvider: MasterKeyProvider
  /** L2 network the v4 stack runs against — keys the v4 ContractService. */
  network: NetworkType
  /** Contract-service options (fetch fn, registry URL) for the v4 ContractService. */
  contractOptions: {
    addressRegistryURL?: string
    [k: string]: unknown
  }
}

/** Build the LIVE wallet from the v4-origin sdk create path. */
export async function createV4BootWallet(args: V4BootWalletArgs): Promise<ObsidionWallet> {
  // Sync require (not import()) — Expo 55/RN 0.83 Metro async chunks never get
  // HMRClient.setup() and crash v4-canonical boot in dev. The require still
  // evaluates only when this function runs (stack:"v4" boot), not at module load.
  const {
    ObsidionWallet: V4ObsidionWallet,
    ObsidionAlphaTestWallet: V4ObsidionAlphaTestWallet,
    createAztecNodeClient: createV4AztecNodeClient,
    getPXEConfig: getV4PXEConfig,
    ContractService: V4ContractService,
  } = require("@obsidion/sdk-mobile-v4") as typeof import("@obsidion/sdk-mobile-v4")
  type V4CreationOptions = Parameters<typeof V4ObsidionWallet.create>[2]
  type V4WalletOpts = Parameters<typeof V4ObsidionWallet.create>[3]

  const node = createV4AztecNodeClient(args.nodeUrl)
  const pxeConfig = Object.assign(getV4PXEConfig(), {
    // Always prove on device — the sandbox/harness rollup verifies real proofs
    // (front-core's isProd gate is a browser-proving workaround, not a mobile one).
    proverEnabled: true,
    dataDirectory: args.dataDirectory,
    l1ChainId: l1ChainIdForNetwork(args.network),
  })
  const WalletClass = args.isTestAccount ? V4ObsidionAlphaTestWallet : V4ObsidionWallet
  const wallet = await WalletClass.create(
    node,
    pxeConfig,
    {
      loggers: {
        pxe: createLogger("pxe"),
        store: createLogger("pxe:store"),
        prover: createLogger("pxe:prover"),
      },
      proverOrOptions: args.prover,
      store: args.store,
      simulator: args.simulator,
    } as V4CreationOptions,
    {
      pendingTxStore: args.pendingTxStore,
      masterKeyProvider: args.masterKeyProvider,
    } as unknown as V4WalletOpts,
  )

  // Initialize the v4 generation's ContractService static. The v4 wallet's
  // account path (ObsidionAccountContractManager) reads `ContractService.
  // getInstance()` from the v4 snapshot's class — a DIFFERENT singleton than
  // front-core's v5 ContractService (which the provider creates). Without this
  // the v4 account manager throws "getInstance requires storage or network".
  // Its own storage instance (not the provider's) so the in-memory artifact
  // cache can't serve a v5 artifact to the v4 loader.
  //
  // KNOWN BROKEN: this whole boot path resolves nothing. The frozen v4 service is compiled
  // against a storage contract MobileContractServiceStorage no longer honours — it reads a
  // persisted address map, an artifact-hash cache, and a local version stamp, all of which
  // went away with the config-profile cutover, and nothing writes the stamp any more. Booting
  // a device into the v4 generation therefore yields empty addresses rather than an error.
  // Reviving it means restoring the full persisted surface the frozen build duck-types
  // against, not just one method. The v4 EXIT path is unaffected: it builds its own
  // NodeContractServiceStorage from the frozen generation's own version.
  const v4ContractStorage = new MobileContractServiceStorage(args.network)
  const v4ContractService = (V4ContractService.getInstance as any)(
    v4ContractStorage,
    node,
    (wallet as any).pxe,
    args.network,
    // The frozen v4 ContractService gates artifact loading on `useHardcodedArtifact`, which the
    // canonical one no longer has. Unset it reads as false there, leaving a cold v4 boot with
    // only its empty PXE cache.
    { ...args.contractOptions, useHardcodedArtifact: true },
    args.contractOptions.addressRegistryURL,
  )

  // Route front-core's contract layer onto the v4 instance. Every front-core
  // `getInstance()` site (TokenService/ServiceBase registration, useAsset, fee
  // paths) reads the v5 ContractService singleton, so without this it
  // loads v5 artifacts against the v4 node — failing the bb VK size check
  // (mega_vk_as_fields 4064 vs 4576). The provider's own `getInstance()` check
  // then adopts this instead of creating a fresh one.
  FrontCoreContractService.adoptInstance(v4ContractService as unknown as FrontCoreContractService)

  // SIPABroadcaster's per-function VKs are v4-sized (4064) — front-core's loader
  // must register the v4 artifact into a v4 PXE, not the bundled v5 one.
  registerGenerationArtifact("v4", "sipaBroadcaster", sipaBroadcasterV4 as never)

  // Paylink creation DEPLOYS an escrow instance, and instance computation
  // (class id / address / init hash) is version-sensitive — the v5 stdlib
  // hashes the v4 artifact to a class id neither chain accepts. Route
  // front-core's paylink hooks (both flavors) onto the v4-origin PaylinkService.
  // wrapWithV4PointRehome converts v5-decoded Points before they hit the v4 PXE.
  setPaylinkServiceFactory(async (deps) => {
    const {
      PaylinkService: V4PaylinkService,
      V4Fr,
      V4Point,
    } = require("@obsidion/sdk-mobile-v4") as typeof import("@obsidion/sdk-mobile-v4")
    const service = new (V4PaylinkService as any)(
      deps.wallet,
      deps.sender,
      deps.tokenService,
      deps.contractService,
      deps.registryAddress,
    )
    return wrapWithV4PointRehome(service, V4Fr, V4Point) as never
  })

  // The send/withdraw TEE dispatch pipeline is protocol-versioned end-to-end
  // (offchain-effect layout, ancestry-hint node APIs, attestation format) —
  // the v5 TokenService calls node APIs a 4.3.0 node doesn't serve and
  // builds attestations the v4 enclave won't sign. Route front-core's asset
  // hook onto the v4-origin TokenService.
  setTokenServiceFactory(async (deps) => {
    const { TokenService: V4TokenService } =
      require("@obsidion/sdk-mobile-v4") as typeof import("@obsidion/sdk-mobile-v4")
    return (await (V4TokenService as any).create(
      deps.wallet,
      deps.account,
      undefined,
      undefined,
      deps.relayerUrl,
      deps.relayerHeaders,
    )) as never
  })

  return wallet as unknown as ObsidionWallet
}
