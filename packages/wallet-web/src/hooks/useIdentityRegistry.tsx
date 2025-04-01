import { useEffect } from "react"
import { useState } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getObsidionDeployer } from "src/utils/obsidionDeployer"
import { IdentityRegistryService } from "@obsidion/kernel"

export const useIdentityRegistry = (wait?: boolean) => {
  const { pxe } = useNetworkContext()
  const [identityRegistryService, setIdentityRegistryService] =
    useState<IdentityRegistryService | null>(null)

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe|| wait) return

      const admin = await getObsidionDeployer(pxe)

      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      let identityRegistryService
      if (!identityRegistryAddress) {
        identityRegistryService = new IdentityRegistryService(admin)
      } else {
        identityRegistryService = new IdentityRegistryService(
          admin,
          identityRegistryAddress,
        )
      }

      setIdentityRegistryService(identityRegistryService)
    }
    initIdentityRegistryService()
  }, [pxe, wait])

  return { identityRegistryService, setIdentityRegistryService }
}
