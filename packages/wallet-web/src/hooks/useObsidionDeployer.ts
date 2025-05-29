import { useState, useEffect } from "react"
import { useNetworkContext } from "src/contexts"
import { AccountWallet } from "@aztec/aztec.js"
import { getObsidionDeployerFPCWallet } from "@obsidion/kernel"

export const useObsidionDeployer = () => {
  const { pxe, currentNetwork, isPXESynched, aztecNode } = useNetworkContext()
  const [obsidionDeployer, setObsidionDeployer] = useState<AccountWallet | undefined>(undefined)
  console.log("obsidionDeployer in useObsidionDeployer", obsidionDeployer)

  useEffect(() => {
    const initObsidionDeployer = async () => {
      if (!pxe || !currentNetwork || !isPXESynched || !aztecNode) return

      try {
        const obsidionDeployer = await getObsidionDeployerFPCWallet(pxe, aztecNode)
        setObsidionDeployer(obsidionDeployer)
      } catch (error) {
        console.log("Error initializing obsidion deployer", error)
      }
    }
    initObsidionDeployer()
  }, [pxe, aztecNode, isPXESynched, currentNetwork])

  return { obsidionDeployer, setObsidionDeployer }
}
