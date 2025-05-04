import { useEffect } from "react"
import { useState } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getObsidionDeployer } from "src/utils/obsidionDeployer"
import { IdentityRegistryService } from "@obsidion/kernel"

export const useIdentityRegistry = (wait?: boolean) => {
  const { pxe, aztecNode, isPXESynched } = useNetworkContext()
  const [identityRegistryService, setIdentityRegistryService] =
    useState<IdentityRegistryService | null>(null)

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !aztecNode || !isPXESynched || wait) return

      try {
        const admin = await getObsidionDeployer(pxe, aztecNode)

        const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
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
