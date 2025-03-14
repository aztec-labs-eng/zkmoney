import { AztecNode, createAztecNodeClient, PXE } from "@aztec/circuit-types"
import { createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { NetworkConfig, NetworkStorage } from "src/backend"
import type { L1Clients } from "@aztec/ethereum"

interface NetworkContextProps {
  pxe: PXE | null
  aztecNode: AztecNode | null
  l1Client: L1Clients | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
}

type NetworkStatus = "stable" | "unstable"

const NetworkContext = createContext<NetworkContextProps | undefined>(undefined)

export const NetworkProvider = ({ children }: { children: ReactNode }) => {
  const [pxe, setPXE] = useState<PXE | null>(null)
  const [aztecNode, setAztecNode] = useState<AztecNode | null>(null)
  const [l1Client, setL1Client] = useState<L1Clients | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)
  const [currentNetwork, setCurrentNetwork] = useState<NetworkConfig | null>(null)

  useEffect(() => {
    const initNetwork = async () => {
      const network = await NetworkStorage.getNetwork()
      setCurrentNetwork(network)
    }
    initNetwork()
  }, [])

  useEffect(() => {
    const initPXE = async () => {
      const network = currentNetwork
      if (!network) return
      // Instantiate pxe with the new pxeURL
      try {
        const client = createPXEClient(network.pxeUrl)

        // Create a promise that rejects after 10 seconds
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
        })

        // Race between the waitForPXE and the timeout
        await Promise.race([waitForPXE(client), timeoutPromise])

        setPXE(client)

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
