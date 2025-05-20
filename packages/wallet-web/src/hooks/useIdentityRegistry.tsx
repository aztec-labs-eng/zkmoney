import { useEffect } from "react"
import { useState } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getObsidionDeployer } from "src/utils/obsidionDeployer"
import { IdentityRegistryService } from "@obsidion/kernel"

export const useIdentityRegistry = (wait?: boolean) => {
  const { pxe, isPXESynched, aztecNode } = useNetworkContext()
  const [identityRegistryService, setIdentityRegistryService] =
    useState<IdentityRegistryService | null>(null)

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !isPXESynched || wait || !aztecNode) return

      try {
        const admin = await getObsidionDeployer(pxe, aztecNode)

        const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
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
  }, [pxe, aztecNode, isPXESynched, wait])

  return { identityRegistryService, setIdentityRegistryService }
}
