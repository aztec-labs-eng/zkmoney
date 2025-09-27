import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import {
  type AztecNode,
  createAztecNodeClient,
  createPXEClient,
  makeFetch,
  type PXE,
  waitForPXE,
} from "@aztec/aztec.js"
import type { ExtendedViemWalletClient } from "@aztec/ethereum"
import { createPXEService, getPXEServiceConfig } from "@aztec/pxe/client/lazy"
import { L1_CHAIN_ID } from "@obsidion/sdk"
import { assert } from "ts-essentials"
import { NETWORK, NetworkConfig, NetworkStorage } from "src/backend"

interface AztecContextProps {
  pxe: PXE | null
  aztecNode: AztecNode | null
  l1Client: ExtendedViemWalletClient | null
  networkStatus: NetworkStatus | null
  currentNetwork: NetworkConfig | null
  setCurrentNetwork: (network: NetworkConfig) => void
  networks: NetworkConfig[]
  setNetworks: (networks: NetworkConfig[]) => void
  setPXE: (pxe: PXE | null) => void
  initializePXE: () => Promise<PXE | undefined>
}

type NetworkStatus = "stable" | "unstable"

const AztecContext = createContext<AztecContextProps | undefined>(undefined)

export const AztecProvider = ({ children }: { children: ReactNode }) => {
  const [pxe, setPXE] = useState<PXE | null>(null)
  const [aztecNode, setAztecNode] = useState<AztecNode | null>(null)
  const [l1Client, setL1Client] = useState<ExtendedViemWalletClient | null>(null)
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null)

  const [networks, setNetworks] = useState<NetworkConfig[]>([])
  const [currentNetwork, setCurrentNetwork] = useState<NetworkConfig | null>(null)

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
  const initializePXE = async () => {
<<<<<<<< HEAD:packages/front-core/src/contexts/useAztecContext.tsx
========
    console.log("initializePXE in useAztecContext...")
>>>>>>>> 564dfb2dce243f29b18bab4d2b8d2ac34f526a53:packages/front-core/src/contexts/useNetworkContext.tsx
    if (pxe) return // Already initialized

    const network = currentNetwork
    if (!network) return

    const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

    const isProd = network.type === NETWORK.TESTNET
    try {
      console.time("createPXEService")

      const node = createAztecNodeClient(network.nodeUrl, {}, fetch)
      setAztecNode(node)

      let newPxe: PXE | null = null
      if (network.pxeUrl !== "") {
        newPxe = createPXEClient(network.pxeUrl)
      } else {
        const config = getPXEServiceConfig()

        config.dataDirectory = network.name
        config.l1ChainId = isProd ? L1_CHAIN_ID.SEPOLIA : L1_CHAIN_ID.LOCAL
<<<<<<<< HEAD:packages/front-core/src/contexts/useAztecContext.tsx
        config.proverEnabled = isProd
========
>>>>>>>> 564dfb2dce243f29b18bab4d2b8d2ac34f526a53:packages/front-core/src/contexts/useNetworkContext.tsx

        newPxe = await createPXEService(node, config)
      }

      // Create a promise that rejects after 10 seconds
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
      })

      // Race between the waitForPXE and the timeout
      await Promise.race([waitForPXE(newPxe), timeoutPromise])
      console.timeEnd("createPXEService")

      setNetworkStatus("stable")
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
        l1Client,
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
