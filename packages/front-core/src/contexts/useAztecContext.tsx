import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import {
  type AztecNode,
  createAztecNodeClient,
  createPXEClient,
  makeFetch,
  type PXE,
  waitForPXE,
} from "@aztec/aztec.js"
// import type { ExtendedViemWalletClient } from "@aztec/ethereum"
import { createPXEService, getPXEServiceConfig } from "@aztec/pxe/client/lazy"
import { L1_CHAIN_ID } from "@obsidion/sdk"
import { assert } from "ts-essentials"
import { NETWORK, NetworkConfig, NetworkStorage } from "src/backend"

interface AztecContextProps {
  pxe: PXE | null
  aztecNode: AztecNode | null
  // l1Client: ExtendedViemWalletClient | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
  setCurrentNetwork: (network: NetworkConfig) => void
  networks: NetworkConfig[]
  setNetworks: (networks: NetworkConfig[]) => void
  setPXE: (pxe: PXE | null) => void
  initializePXE: (store?: any) => Promise<PXE | undefined>
}

type NetworkStatus = "stable" | "unstable"

const AztecContext = createContext<AztecContextProps | undefined>(undefined)

export const AztecProvider = ({ children }: { children: ReactNode }) => {
  const [pxe, setPXE] = useState<PXE | null>(null)
  const [aztecNode, setAztecNode] = useState<AztecNode | null>(null)
  // const [l1Client, setL1Client] = useState<ExtendedViemWalletClient | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)

  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [currentNetwork, setCurrentNetwork] = useState<NetworkConfig | null>(null)

  // Load networks from storage on initial load
  useEffect(() => {
    const loadNetworks = async () => {
      console.log("loading networks")
      const storedNetworks = await NetworkStorage.get().getAllNetworkConfigs()
      console.log("storedNetworks", storedNetworks)
      setNetworks(Object.values(storedNetworks))

      const current = Object.values(storedNetworks).find((n) => n.current)
      console.log("current", current)
      if (current) {
        console.log("setting current network")
        setCurrentNetwork(current)
      }
    }

    loadNetworks()
  }, [])

  // Create a separate function to initialize PXE that can be called directly
  const initializePXE = async (store?: any) => {
    console.log("initializePXE...")
    if (pxe) return // Already initialized

    const network = currentNetwork
    console.log("network", network)
    if (!network) return

    const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

    const isProd = network.type === NETWORK.TESTNET
    try {
      // console.time("createPXEService")

      const node = createAztecNodeClient(network.nodeUrl, {}, fetch)
      console.log("node", node)
      setAztecNode(node)

      let newPxe: PXE | null = null
      if (network.pxeUrl !== "") {
        console.log("creating pxe client with URL:", network.pxeUrl)

        // Test if basic fetch works
        // try {
        //   console.log("Testing basic fetch to PXE...")
        //   const testResponse = await globalThis.fetch(network.pxeUrl, {
        //     method: "POST",
        //     headers: { "Content-Type": "application/json" },
        //     body: JSON.stringify({
        //       jsonrpc: "2.0",
        //       method: "getNodeInfo",
        //       params: [],
        //       id: 1,
        //     }),
        //   })
        //   console.log("Test fetch response status:", testResponse.status)
        //   const testJson = await testResponse.json()
        //   console.log("Test fetch response:", JSON.stringify(testJson).substring(0, 200))
        // } catch (testError) {
        //   console.error("Test fetch failed:", testError)
        // }

        // Note: We don't use the custom retry fetch for PXE because
        // it can cause issues with React Native's fetch polyfill.
        // The built-in fetch should be sufficient for PXE communication.
        newPxe = createPXEClient(network.pxeUrl)

        console.log("pxe client created, waiting for connection...")
      } else {
        console.log("creating pxe service with config")
        const config = getPXEServiceConfig()
        console.log("config", config)
        config.dataDirectory = network.name
        console.log("setting data directory")
        config.l1ChainId = isProd ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL
        console.log("setting l1 chain id")
        config.proverEnabled = isProd
        console.log("getting l1 contracts")
        config.l1Contracts = await node.getL1ContractAddresses()
        console.log("l1 contracts", config.l1Contracts)

        // Pass store to createPXEService if provided (for React Native SQLite)
        const options = store ? { store } : {}
        newPxe = await createPXEService(node, config, options)
        console.log("pxe service created")

        // Create a promise that rejects after 30 seconds (increased for mobile/network conditions)
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(
            () =>
              reject(
                new Error(
                  `PXE connection timeout after 30 seconds. PXE URL: ${network.pxeUrl}. Please check if the PXE server is running and accessible.`,
                ),
              ),
            30000,
          )
        })
        await Promise.race([waitForPXE(newPxe), timeoutPromise])
      }

      setNetworkStatus("stable")
      setPXE(newPxe)
      return newPxe
    } catch (error) {
      console.error("Error initializing PXE", error)
      setNetworkStatus("unstable")
      throw error // Propagate the error so callers know initialization failed
    }
  }

  return (
    <AztecContext.Provider
      value={{
        pxe,
        aztecNode,
        // l1Client,
        networkStatus,
        currentNetwork,
        setCurrentNetwork,
        networks,
        setNetworks,
        setPXE,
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
