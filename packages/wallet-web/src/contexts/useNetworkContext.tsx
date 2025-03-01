import { AztecNode, PXE } from "@aztec/circuit-types"
import { createPXEClient, waitForPXE } from "@aztec/aztec.js"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { NetworkStorage } from "src/backend"
import { L1Clients } from "@aztec/ethereum"

interface NetworkContextProps {
  pxe: PXE | null
  node: AztecNode | null
  l1Client: L1Clients | null
  updateNetworkProvider: () => void
  networkStatus: NetworkStatus | null
}

type NetworkStatus = "stable" | "unstable"

const NetworkContext = createContext<NetworkContextProps | undefined>(undefined)

export const NetworkProvider = ({ children }: { children: ReactNode }) => {
  const [pxe, setPXE] = useState<PXE | null>(null)
  const [node, setNode] = useState<AztecNode | null>(null)
  const [l1Client, setL1Client] = useState<L1Clients | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)

  const initPXE = async () => {
    const pxeURL = NetworkStorage.getNetwork().pxeUrl
    // Instantiate pxe with the new pxeURL
    try {
      const client = createPXEClient(pxeURL)
      await waitForPXE(client)
      setPXE(client)
      setNetworkStatus("stable")
    } catch (error) {
      console.error("Error initializing PXE", error)
      setNetworkStatus("unstable")
    }
  }

  useEffect(() => {
    initPXE()
  }, [])

  const updateNetworkProvider = async () => {
    initPXE()
  }

  return (
    <NetworkContext.Provider
      value={{
        pxe,
        node,
        l1Client,
        updateNetworkProvider,
        networkStatus,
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
