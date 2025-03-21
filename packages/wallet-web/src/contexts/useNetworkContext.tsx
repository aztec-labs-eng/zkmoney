import { type AztecNode, createAztecNodeClient, type PXE, waitForPXE } from "@aztec/aztec.js"
import { createContext, useContext, ReactNode, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { NetworkConfig, NetworkStorage } from "src/backend"
import type { L1Clients } from "@aztec/ethereum"
import { createPXEService, getPXEServiceConfig, PXEService } from "@aztec/pxe/client/lazy"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SchnorrAccountContractArtifact } from "@aztec/noir-contracts.js/SchnorrAccount"

interface NetworkContextProps {
  pxe: PXEService | null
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
  const [pxe, setPXE] = useState<PXEService | null>(null)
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
      if (!network) return
      // Instantiate pxe with the new pxeURL
      try {
        const node = await createAztecNodeClient(network.nodeUrl)

        const config = getPXEServiceConfig()
        config.dataDirectory = "pxe"
        config.proverEnabled = false
        const pxe = await createPXEService(node, config)

        // Create a promise that rejects after 10 seconds
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error("PXE connection timeout after 10 seconds")), 10000)
        })

        // Race between the waitForPXE and the timeout
        await Promise.race([waitForPXE(pxe), timeoutPromise])

        // const testAccounts = await getInitialTestAccountsWallets(pxe)
        // const testAccount = testAccounts[0]

        // console.log("testAccount.address", testAccount.getAddress())
        // console.log("testAccounts", testAccount.getCompleteAddress())
        // console.log("testAccount.secretKey", testAccount.getSecretKey())

        // await pxe.registerAccount(
        //   testAccount.getSecretKey(),
        //   (
        //     await testAccount.getCompleteAddress()
        //   ).partialAddress,
        // )

        // const filter = {
        //   contractAddress: testAccount.getAddress(),
        // }
        // const contractLogs = await node.getContractClassLogs(filter)
        // console.log("contractLogs", contractLogs)
        // const contract = await node.getContract(testAccount.getAddress())
        // console.log("testAccount contract", contract)
        // if (contract) {
        //   await pxe.registerContract({
        //     instance: contract,
        //     artifact: SchnorrAccountContractArtifact,
        //   })
        // }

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
