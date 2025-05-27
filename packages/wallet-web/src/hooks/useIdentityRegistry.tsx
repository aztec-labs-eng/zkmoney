import { useEffect } from "react"
import { useState } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import { ContractService, IdentityRegistryService } from "@obsidion/kernel"

export const useIdentityRegistry = () => {
  const { pxe, isPXESynched, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [identityRegistryService, setIdentityRegistryService] =
    useState<IdentityRegistryService | null>(null)

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !isPXESynched || !aztecNode || !obsidionDeployer) return

      try {
        const admin = obsidionDeployer

        if (!admin) return

        // const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
        const identityRegistryAddress = await ContractService.getInstance().getContractAddress(
          "identityRegistry",
        )
        console.log("identityRegistryAddress: ", identityRegistryAddress)
        let identityRegistryService
        if (!identityRegistryAddress) {
          identityRegistryService = new IdentityRegistryService(admin)
        } else {
          identityRegistryService = new IdentityRegistryService(admin, identityRegistryAddress)
        }

        setIdentityRegistryService(identityRegistryService)
      } catch (error) {
        console.error("Failed to initialize identity registry service", error)
      }
    }
    initIdentityRegistryService()
  }, [pxe, aztecNode, isPXESynched, obsidionDeployer])

  return { identityRegistryService, setIdentityRegistryService }
}
