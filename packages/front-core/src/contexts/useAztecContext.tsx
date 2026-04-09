import { createContext, useContext, ReactNode, useEffect, useState } from "react"

import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { L1_CHAIN_ID, ObsidionWallet, ObsidionAlphaTestWallet } from "@obsidion/sdk"
import { assert } from "ts-essentials"
import { NETWORK, NetworkConfig, NetworkStorage } from "src/backend"
import { PXE } from "@aztec/pxe/client/lazy"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createLogger } from "@aztec/foundation/log"
import { isBrowserEnvironment } from "src/utils"
import type { PrivateKernelProver } from "@aztec/stdlib/interfaces/client"
import type { AztecAsyncKVStore } from "@aztec/kv-store"
import type { CircuitSimulator } from "@aztec/simulator/client"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

interface AztecContextProps {
  obsidionWallet: ObsidionWallet | undefined
  // pxe: PXE | null
  // aztecNode: AztecNode | null
  l1Client: ExtendedViemWalletClient | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
  setCurrentNetwork: (network: NetworkConfig) => void
  networks: NetworkConfig[]
  setNetworks: (networks: NetworkConfig[]) => void
  rollupAddress: string
  // setPXE: (pxe: PXE | null) => void
  initializePXE: (
    prover?: PrivateKernelProver,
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
  // - Pass a PrivateKernelProver (e.g., BBRNPrivateKernelProver from @obsidion/aztec-react-native-prover)
  // - Pass a store (e.g., OPSqliteKVStore from @obsidion/aztec-sqlite-store)
  const initializePXE = async (
    customProver?: PrivateKernelProver,
    customStore?: AztecAsyncKVStore,
    customSimulator?: CircuitSimulator,
  ) => {
    // if (pxe) return // Already initialized

    if (obsidionWallet) return // Already initialized

    const network = currentNetwork
    console.log("network", network)
    if (!network) return
    console.log("network found")

    // const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)
    // const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

    const isProd = network.type === NETWORK.TESTNET
    console.log("isProd", isProd)
    try {
      // console.time("createPXEService")

      // const node = createAztecNodeClient(network.nodeUrl, {}, fetch)
      const node = createAztecNodeClient(network.nodeUrl)
      // setAztecNode(node)
      console.log("node created")

      let newPxe: PXE | undefined
      if (network.pxeUrl !== "") {
        throw new Error("PXE URL should be empty")
      } else {
        // Create browser-compatible PXE using client/lazy (imported at top)
        // Workaround: Browser environments have proving issues, so we disable it
        // Mobile environments work fine, so we enable proving in production
        // const proverEnabled = isBrowserEnvironment() ? false : isProd
        const proverEnabled = isProd

        const pxeConfig = Object.assign(getPXEConfig(), {
          proverEnabled,
          // wallet-mobile injects a native prover/store/simulator through initializePXE,
          // so enable proveTx perf logs for that runtime only.
          proveTxPerfLogs: !!customProver || !!customStore || !!customSimulator,
          dataDirectory: network.name,
          l1ChainId: isProd ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL,
        })

        // Enable loggers to see detailed timing information
        // For mobile:
        // - customProver should be BBRNPrivateKernelProver from @obsidion/aztec-react-native-prover
        // - customStore should be OPSqliteKVStore from @obsidion/aztec-sqlite-store
        const WalletClass = isTestAccount ? ObsidionAlphaTestWallet : ObsidionWallet
        const obsidionWallet = await WalletClass.create(node, pxeConfig, {
          loggers: {
            pxe: createLogger("pxe"),
            store: createLogger("pxe:store"),
            prover: createLogger("pxe:prover"),
          },
          proverOrOptions: customProver,
          store: customStore,
          simulator: customSimulator,
        })
        newPxe = obsidionWallet.pxe
        setObsidionWallet(obsidionWallet)

        const nodeInfo = await obsidionWallet.node.getNodeInfo()
        setRollupAddress(nodeInfo.l1ContractAddresses.rollupAddress.toString())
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
      console.error("Error initializing PXE")
      console.error("Error type:", error?.constructor?.name)

      // Log all enumerable properties of the error
      if (error && typeof error === "object") {
        console.error(
          "Error properties:",
          JSON.stringify(error, Object.getOwnPropertyNames(error), 2),
        )
      }

      // Also log the raw error
      console.error("Raw error:", error)

      setNetworkStatus("unstable")
      throw error
    }
  }

  return (
    <AztecContext.Provider
      value={{
        obsidionWallet,
        // pxe,
        // aztecNode,
        l1Client,
        networkStatus,
        currentNetwork,
        setCurrentNetwork,
        networks,
        setNetworks,
        rollupAddress,
        // setPXE,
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
