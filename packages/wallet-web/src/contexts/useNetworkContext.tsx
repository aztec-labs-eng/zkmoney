import {
  type AztecNode,
  createAztecNodeClient,
  createLogger,
  createPXEClient,
  type PXE,
  waitForPXE,
} from "@aztec/aztec.js"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { NETWORK, NetworkConfig, NetworkStorage } from "src/backend"
import type { L1Clients } from "@aztec/ethereum"
import { createPXEService, getPXEServiceConfig } from "@aztec/pxe/client/lazy"
import { L1_CHAIN_ID } from "@obsidion/kernel"
interface NetworkContextProps {
  pxe: PXE | null
  aztecNode: AztecNode | null
  l1Client: L1Clients | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
  setCurrentNetwork: (network: NetworkConfig) => void
  networks: NetworkConfig[]
  setNetworks: (networks: NetworkConfig[]) => void
}

type NetworkStatus = "stable" | "unstable"

const NetworkContext = createContext<NetworkContextProps | undefined>(undefined)

export const NetworkProvider = ({ children }: { children: ReactNode }) => {
  const [pxe, setPXE] = useState<PXE | null>(null)
  const [aztecNode, setAztecNode] = useState<AztecNode | null>(null)
  const [l1Client, setL1Client] = useState<L1Clients | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)

  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [currentNetwork, setCurrentNetwork] = useState<NetworkConfig | null>(null)

  // Load networks from storage on initial load
  useEffect(() => {
    const loadNetworks = async () => {
      const storedNetworks = await NetworkStorage.getAllNetworkConfigs()
      setNetworks(Object.values(storedNetworks))

      const current = Object.values(storedNetworks).find((n) => n.current)
      if (current) {
        setCurrentNetwork(current)
      }
    }

    loadNetworks()
  }, [])

  useEffect(() => {
    const current = networks.find((n) => n.current)
    if (current) {
      setCurrentNetwork(current)
    }
  }, [])

  useEffect(() => {
    const initPXE = async () => {
      const network = currentNetwork
      console.log("network: ", network)
      if (!network) return
      const isProd = network.type === NETWORK.TESTNET
      // Instantiate pxe with the new pxeURL

      let pxe: PXE | null = null
      try {
        console.log("network.nodeUrl: ", network.nodeUrl)
        const node = createAztecNodeClient(network.nodeUrl)
        console.log("node: ", node)

        if (network.pxeUrl !== "") {
          pxe = createPXEClient(network.pxeUrl)
        } else {
          console.time("createPXEService")
          const config = getPXEServiceConfig()
          config.dataDirectory = network.name
          config.l1ChainId = isProd ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL

          // TODO: set this false only in initialization.
          // after that, set it to true to enable prover
          const storedProverSetting = localStorage.getItem("prover_enabled")
          if (storedProverSetting !== null) {
            // User has explicitly set a preference
            config.proverEnabled =
              storedProverSetting === "true"
                ? true
                : storedProverSetting === "false"
                ? false
                : isProd
          } else {
            // No user preference, default to isProd
            config.proverEnabled = isProd
          }

          console.log("creating pxe with config: ", config)

          pxe = await createPXEService(node, config)
        }

        // Create a promise that rejects after 10 seconds
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
        })

        // Race between the waitForPXE and the timeout
        await Promise.race([waitForPXE(pxe), timeoutPromise])
        console.timeEnd("createPXEService")

        setPXE(pxe)
        setAztecNode(node)
        setNetworkStatus("stable")
      } catch (error) {
        console.error("Error initializing PXE", error)
        setNetworkStatus("unstable")
      }
    }
    initPXE()
  }, [currentNetwork])

  return (
    <NetworkContext.Provider
      value={{
        pxe,
        aztecNode,
        l1Client,
        networkStatus,
        currentNetwork,
        setCurrentNetwork,
        networks,
        setNetworks,
      }}
    >
      {children}
    </NetworkContext.Provider>
  )
}

export const useNetworkContext = () => {
  const context = useContext(NetworkContext)
  assert(context, "useNetworkContext must be used within a NetworkProvider")
  return context
}
