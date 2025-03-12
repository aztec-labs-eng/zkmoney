import { useState, useEffect } from "react"
import { AddressStorage, NetworkStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getTestAccounts } from "src/utils/testAccounts"
import { EmailRegistryService } from "@obsidion/kernel"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://registry.obsidion.xyz/email"
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

export const useEmail = () => {
  const { pxe } = useNetworkContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  useEffect(() => {
    const initEmailService = async () => {
      if (!pxe) return
      const admin = (await getTestAccounts(pxe))[0]
      const networkId = NetworkStorage.getNetwork().id
      console.log("backendUrl:")

      const emailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
      let emailRegistryService
      if (!emailRegistryAddress) {
        emailRegistryService = new EmailRegistryService(
          admin,
          backendUrl,
          googleClientId,
          networkId,
        )
      } else {
        emailRegistryService = new EmailRegistryService(
          admin,
          backendUrl,
          googleClientId,
          networkId,
          emailRegistryAddress,
        )
      }

      setEmailRegistryService(emailRegistryService)
    }
    initEmailService()
  }, [pxe])

  return { emailRegistryService, setEmailRegistryService }
}
