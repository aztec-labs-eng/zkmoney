import { createContext, useContext, ReactNode, useEffect, useState } from "react"

import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import {
  L1_CHAIN_ID,
  ObsidionWallet,
  ObsidionAlphaTestWallet,
  Network,
  type IPendingTxStore,
  type MasterKeyProvider,
} from "@obsidion/sdk"
import {
  NetworkStorage,
  type NetworkConfig,
  generationStorePrefix,
  manifestCanonicalVersion,
  setActiveGenerationNode,
  setActiveNetworkId,
} from "src/core"
import { assert } from "ts-essentials"
import { PXE } from "@aztec/pxe/client/lazy"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getPXEConfig } from "@aztec/pxe/config"
import { createLogger } from "@aztec/foundation/log"
import type { PrivateKernelProver } from "@aztec/stdlib/interfaces/client"
import type { AztecAsyncKVStore } from "@aztec/kv-store"
import type { CircuitSimulator } from "@aztec/simulator/client"
import { logger } from "src/utils/logger"

/**
 * Options bundle for {@link AztecContextProps.initializePXE}. The two
 * cancel/speed-up wallet hooks (C1 + C2 from the cancel-tx review):
 *
 *   - `pendingTxStore`     — encrypted persistent `PendingTxStore` constructed
 *     in mobile boot. When omitted, the wallet falls back to its
 *     `InMemoryPendingTxStore` default (the prior behaviour).
 *   - `masterKeyProvider`  — required by `wallet.proveCancel` /
 *     `wallet.proveSpeedUp`. Mobile wires a `MobileAlphaAuthService`-backed
 *     provider; tests + non-mobile pass undefined.
 */
export interface InitializePXEOptions {
  prover?: PrivateKernelProver
  store?: AztecAsyncKVStore
  simulator?: CircuitSimulator
  pendingTxStore?: IPendingTxStore
  masterKeyProvider?: MasterKeyProvider
  /**
   * Pre-built wallet to adopt instead of constructing one here. The generation
   * seam: when the canonical generation's `stack` is "v4", the platform layer
   * builds the wallet from the v4-origin sdk create path (sdk-mobile-v4, whose
   * @aztec/* resolve to 4.3.0) and hands it in — this module's own runtime
   * imports are the current (5.0.1) stack and must not touch a v4 node.
   * When set, the other options are ignored (they were consumed by the caller's
   * create).
   */
  wallet?: ObsidionWallet
}

interface AztecContextProps {
  obsidionWallet: ObsidionWallet | undefined
  // pxe: PXE | null
  // aztecNode: AztecNode | null
  l1Client: ExtendedViemWalletClient | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
  networks: NetworkConfig[]
  setNetworks: (networks: NetworkConfig[]) => void
  rollupAddress: string
  // setPXE: (pxe: PXE | null) => void
  /**
   * Backward-compatible signature: positional args remain (prover, store,
   * simulator) so existing callers continue to compile. New cancel/speed-up
   * wiring should use the options-bag form: pass an
   * {@link InitializePXEOptions} as the single argument.
   */
  initializePXE: (
    proverOrOptions?: PrivateKernelProver | InitializePXEOptions,
    store?: AztecAsyncKVStore,
    simulator?: CircuitSimulator,
  ) => Promise<PXE | undefined>
}

type NetworkStatus = "stable" | "unstable"

const AztecContext = createContext<AztecContextProps | undefined>(undefined)

export const AztecProvider = ({
  children,
  isTestAccount,
}: {
  children: ReactNode
  isTestAccount?: boolean
}) => {
  const [obsidionWallet, setObsidionWallet] = useState<ObsidionWallet | undefined>()
  // const [pxe, setPXE] = useState<PXE | null>(null)
  // const [aztecNode, setAztecNode] = useState<AztecNode | null>(null)
  const [l1Client, setL1Client] = useState<ExtendedViemWalletClient | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)

  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [currentNetwork, setCurrentNetwork] = useState<NetworkConfig | null>(null)
  const [rollupAddress, setRollupAddress] = useState<string>("")

  // Load networks from storage on initial load
  useEffect(() => {
    const loadNetworks = async () => {
      const storedNetworks = await NetworkStorage.get().getAllNetworkConfigs()
      setNetworks(Object.values(storedNetworks))

      const current = Object.values(storedNetworks).find((n) => n.current)
      if (current) {
        setCurrentNetwork(current)
      }
    }

    loadNetworks()
  }, [])

  // Create a separate function to initialize PXE that can be called directly
  // For mobile:
  // - Pass an InitializePXEOptions bag with prover, store, simulator,
  //   pendingTxStore, masterKeyProvider.
  //
  // Backward compat: legacy callers may pass `(prover, store, simulator)`
  // positionally. Detect the shape on entry and normalize.
  const initializePXE = async (
    proverOrOptions?: PrivateKernelProver | InitializePXEOptions,
    legacyStore?: AztecAsyncKVStore,
    legacySimulator?: CircuitSimulator,
  ) => {
    const isOptionsBag =
      typeof proverOrOptions === "object" &&
      proverOrOptions !== null &&
      ("prover" in proverOrOptions ||
        "store" in proverOrOptions ||
        "simulator" in proverOrOptions ||
        "pendingTxStore" in proverOrOptions ||
        "masterKeyProvider" in proverOrOptions ||
        "wallet" in proverOrOptions)
    const opts: InitializePXEOptions = isOptionsBag
      ? (proverOrOptions as InitializePXEOptions)
      : {
          prover: proverOrOptions as PrivateKernelProver | undefined,
          store: legacyStore,
          simulator: legacySimulator,
        }
    const customProver = opts.prover
    const customStore = opts.store
    const customSimulator = opts.simulator
    const customPendingTxStore = opts.pendingTxStore
    const customMasterKeyProvider = opts.masterKeyProvider
    // if (pxe) return // Already initialized

    if (obsidionWallet) return // Already initialized

    const network = currentNetwork
    logger.log("network", network)
    if (!network) return
    logger.log("network found")

    // const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)
    // const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

    // Prod = not the local sandbox (testnet AND mainnet enable the native prover
    // and the production tx timeout). The one per-network value is `l1ChainId`,
    // selected by `network.type` below rather than off this flag.
    const isProd = network.type !== Network.SANDBOX
    logger.log("isProd", isProd)
    try {
      // Adoption path: the caller already built the wallet through a
      // generation-specific create (v4 boot). Skip construction, keep the
      // same context wiring.
      if (opts.wallet) {
        setObsidionWallet(opts.wallet)
        // Publish this generation's node so front-core node-RPC callers use it
        // instead of a fresh 5.0.1 client (which can't talk to a v4 node).
        setActiveGenerationNode(opts.wallet.node)
        const nodeInfo = await opts.wallet.node.getNodeInfo()
        const rollup = nodeInfo.l1ContractAddresses.rollupAddress.toString()
        setRollupAddress(rollup)
        setActiveNetworkId(rollup)
        setNetworkStatus("stable")
        return opts.wallet.pxe
      }

      // console.time("createPXEService")

      // const node = createAztecNodeClient(network.nodeUrl, {}, fetch)
      const node = createAztecNodeClient(network.nodeUrl)
      // setAztecNode(node)
      logger.log("node created")

      let newPxe: PXE | undefined
      {
        // Create browser-compatible PXE using client/lazy (imported at top)
        // Workaround: Browser environments have proving issues, so we disable it
        // Enable client proving whenever a native prover is injected (mobile),
        // not only on testnet — otherwise sandbox boots would submit an empty
        // proof and never exercise the native chonk prover.
        const proverEnabled = isProd || !!customProver

        const pxeConfig = Object.assign(getPXEConfig(), {
          proverEnabled,
          // wallet-mobile injects a native prover/store/simulator through initializePXE,
          // so enable proveTx perf logs for that runtime only.
          proveTxPerfLogs: !!customProver || !!customStore || !!customSimulator,
          // Store keyed by generation×network — each generation runs its own
          // PXE store. Boot uses the manifest's canonical version; detection
          // drives re-init on a cutover flip (generationRegistry).
          dataDirectory: generationStorePrefix(manifestCanonicalVersion(), network.name),
          l1ChainId:
            network.type === Network.MAINNET
              ? L1_CHAIN_ID.MAINNET
              : network.type === Network.TESTNET
              ? L1_CHAIN_ID.SEPOLIA
              : L1_CHAIN_ID.LOCAL,
        })

        // Enable loggers to see detailed timing information
        // For mobile:
        // - customProver should be BBRNPrivateKernelProver from @obsidion/aztec-react-native-prover
        // - customStore should be OPSqliteKVStore from @obsidion/aztec-sqlite-store
        const WalletClass = isTestAccount ? ObsidionAlphaTestWallet : ObsidionWallet
        // C1 + C2 (cancel-tx review): forward the persistent pendingTxStore
        // and the masterKeyProvider (when supplied) into the wallet so
        // `sendTx` writes records into the same store the
        // `TxLifecycleService` reads, and `proveCancel` / `proveSpeedUp`
        // can derive ovsk / tsk.
        const obsidionWallet = await WalletClass.create(
          node,
          pxeConfig,
          {
            loggers: {
              pxe: createLogger("pxe"),
              store: createLogger("pxe:store"),
              prover: createLogger("pxe:prover"),
            },
            proverOrOptions: customProver,
            store: customStore,
            simulator: customSimulator,
          },
          {
            pendingTxStore: customPendingTxStore,
            masterKeyProvider: customMasterKeyProvider,
          },
        )
        newPxe = obsidionWallet.pxe
        setObsidionWallet(obsidionWallet)
        setActiveGenerationNode(obsidionWallet.node)

        const nodeInfo = await obsidionWallet.node.getNodeInfo()
        const rollup = nodeInfo.l1ContractAddresses.rollupAddress.toString()
        setRollupAddress(rollup)
        setActiveNetworkId(rollup)
      }

      // Create a promise that rejects after 10 seconds
      // const timeoutPromise = new Promise((_, reject) => {
      //   setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
      // })
      // const timeoutPromise = new Promise((_, reject) => {
      //   setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
      // })

      // // Race between the waitForPXE and the timeout
      // await Promise.race([waitForPXE(newPxe), timeoutPromise])
      // console.timeEnd("createPXEService")
      // // Race between the waitForPXE and the timeout
      // await Promise.race([waitForPXE(newPxe), timeoutPromise])
      // console.timeEnd("createPXEService")

      setNetworkStatus("stable")
      return newPxe
    } catch (error) {
      // console.error("Error initializing PXE", error)
      // setNetworkStatus("unstable")
      // throw error // Propagate the error so callers know initialization failed
      logger.error("Error initializing PXE")
      logger.error("Error type:", error?.constructor?.name)

      // Log all enumerable properties of the error
      if (error && typeof error === "object") {
        logger.error(
          "Error properties:",
          JSON.stringify(error, Object.getOwnPropertyNames(error), 2),
        )
      }

      // Also log the raw error
      logger.error("Raw error:", error)

      setNetworkStatus("unstable")
      throw error
    }
  }

  return (
    <AztecContext.Provider
      value={{
        obsidionWallet,
        l1Client,
        networkStatus,
        currentNetwork,
        networks,
        setNetworks,
        rollupAddress,
        initializePXE,
      }}
    >
      {children}
    </AztecContext.Provider>
  )
}

export const useAztecContext = () => {
  const context = useContext(AztecContext)
  assert(context, "useAztecContext must be used within an AztecProvider")
  return context
}
