/**
 * v4 boot-wallet create path (dual-stack U5). When the canonical generation is
 * stack:"v4", the app's LIVE wallet must come from the frozen sdk snapshot —
 * front-core's own runtime imports are the nightly stack, whose node client
 * speaks `aztec_*` RPC and can't handshake a 4.3.0 `node_*` node. Everything
 * version-sensitive here (node client, PXE config, wallet classes) imports via
 * @obsidion/sdk-mobile-v4, which the Metro resolver routes into the v4 physical
 * install (generations/v4/node_modules).
 *
 * The casts are the version seam: the injected prover/store/simulator/logger
 * instances are built against nightly interfaces and duck-type into the 4.3.0
 * ones (the compiled native runtime's noir rev IS the v4.3.0 build). A real
 * interface divergence surfaces as a loud runtime failure at PXE init, not a
 * silent wrong-version proof.
 */
import { createLogger } from "@aztec/foundation/log"
import type { IPendingTxStore, MasterKeyProvider, ObsidionWallet } from "@obsidion/sdk"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

// The v4 sdk snapshot is imported DYNAMICALLY inside createV4BootWallet (below),
// never at module load. Its whole ESM tree (generations/v4) evaluates only when
// a stack:"v4" generation is actually canonical — so v5-canonical boots without
// pulling the frozen v4 stack into evaluation (which Metro's ESM interop can't
// bundle-evaluate at boot). See MigrationMount for the same discipline.

export interface V4BootWalletArgs {
  nodeUrl: string
  isProd: boolean
  /** Generation×network-prefixed PXE store namespace (generationStorePrefix). */
  dataDirectory: string
  isTestAccount: boolean
  prover: unknown
  store: unknown
  simulator: unknown
  pendingTxStore: IPendingTxStore
  masterKeyProvider: MasterKeyProvider
}

/** Build the LIVE wallet from the v4-origin sdk create path. */
export async function createV4BootWallet(args: V4BootWalletArgs): Promise<ObsidionWallet> {
  // Dynamic import: evaluates the v4 sdk snapshot only now, not at module load.
  const {
    ObsidionWallet: V4ObsidionWallet,
    ObsidionAlphaTestWallet: V4ObsidionAlphaTestWallet,
    createAztecNodeClient: createV4AztecNodeClient,
    getPXEConfig: getV4PXEConfig,
  } = await import("@obsidion/sdk-mobile-v4")
  type V4CreationOptions = Parameters<typeof V4ObsidionWallet.create>[2]
  type V4WalletOpts = Parameters<typeof V4ObsidionWallet.create>[3]

  const node = createV4AztecNodeClient(args.nodeUrl)
  const pxeConfig = Object.assign(getV4PXEConfig(), {
    // Always prove on device — the sandbox/harness rollup verifies real proofs
    // (front-core's isProd gate is a browser-proving workaround, not a mobile one).
    proverEnabled: true,
    dataDirectory: args.dataDirectory,
    l1ChainId: args.isProd ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL,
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
  return wallet as unknown as ObsidionWallet
}
