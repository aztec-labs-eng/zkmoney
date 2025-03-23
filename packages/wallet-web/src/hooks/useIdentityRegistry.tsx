import { useEffect } from "react"
import { useState } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getTestAccounts } from "src/utils/testAccounts"
import { IdentityRegistryService } from "@obsidion/kernel"

export const useIdentityRegistry = (wait?: boolean) => {
  const { pxe, currentNetwork } = useNetworkContext()
  const [identityRegistryService, setIdentityRegistryService] = useState<IdentityRegistryService | null>(
    null,
  )

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !currentNetwork || wait) return
      
      const admin = await getTestAccounts(pxe)
      const networkId = currentNetwork.id

      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      let identityRegistryService
      if (!identityRegistryAddress) {
        identityRegistryService = new IdentityRegistryService(
          admin,
          networkId,
        )
      } else {
        identityRegistryService = new IdentityRegistryService(
          admin,
          networkId,
          identityRegistryAddress,
        )
      }

      setIdentityRegistryService(identityRegistryService)
    }
    initIdentityRegistryService()
  }, [pxe, wait, currentNetwork])

  return { identityRegistryService, setIdentityRegistryService }
}
