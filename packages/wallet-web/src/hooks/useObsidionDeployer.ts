import { useState, useEffect } from "react"
import { useNetworkContext } from "src/contexts"
import { AccountWallet } from "@aztec/aztec.js"
import { ContractService, getObsidionDeployerFPCWallet } from "@obsidion/kernel"
import { NetworkStorage } from "src/backend"

export const useObsidionDeployer = () => {
  const { pxe, currentNetwork, aztecNode } = useNetworkContext()
  const [obsidionDeployer, setObsidionDeployer] = useState<AccountWallet | undefined>(undefined)
  const [contractService, setContractService] = useState<ContractService | null>(null)

  useEffect(() => {
    const initializeContractService = async () => {
      if (!pxe || !aztecNode || !currentNetwork || contractService) return

      try {
        const network = await NetworkStorage.getNetwork()
        console.log("initializing contract service: ", network)
        setContractService(ContractService.getInstance(aztecNode, pxe, network.type as any))
      } catch (err) {
        console.error("Initialization failed:", err)
        setContractService(null)
      }
    }
    initializeContractService()
  }, [pxe, aztecNode, currentNetwork, contractService])

  useEffect(() => {
    const initObsidionDeployer = async () => {
      if (!pxe || !aztecNode || !contractService) return

      try {
        const obsidionDeployer = await getObsidionDeployerFPCWallet(pxe, aztecNode)

        // check if the contract is already registered
        const contractMetadata = await pxe.getContractMetadata(obsidionDeployer.getAddress())

        if (contractMetadata.contractInstance) {
          console.log("Contract already registered")
          setObsidionDeployer(obsidionDeployer)
        }
      } catch (error) {
        console.log("Error initializing obsidion deployer", error)
      }
    }
    initObsidionDeployer()
  }, [pxe, aztecNode, contractService])

  return { obsidionDeployer, setObsidionDeployer, contractService }
}
