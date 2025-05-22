import { useState, useEffect } from "react"
import { useNetworkContext } from "src/contexts"
import { AccountWallet } from "@aztec/aztec.js"
import { getObsidionDeployer } from "src/utils"

export const useObsidionDeployer = () => {
  const { pxe, currentNetwork, isPXESynched, aztecNode } = useNetworkContext()
  const [obsidionDeployer, setObsidionDeployer] = useState<AccountWallet | undefined>(undefined)

  useEffect(() => {
    const initObsidionDeployer = async () => {
      if (!pxe || !currentNetwork || !isPXESynched || !aztecNode) return

      try {
        const obsidionDeployer = await getObsidionDeployer(pxe, aztecNode)
        setObsidionDeployer(obsidionDeployer)
      } catch (error) {
        console.log("Error initializing obsidion deployer", error)
      }
    }
    initObsidionDeployer()
  }, [pxe, aztecNode, isPXESynched, currentNetwork])

  return { obsidionDeployer, setObsidionDeployer }
}
