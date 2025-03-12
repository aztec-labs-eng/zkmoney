import { useState } from "react"
import { useEffect } from "react"
import { AddressStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getTestAccounts } from "src/utils/testAccounts"
import { EmailRegistryService } from "src/utils/zklogin/EmailRegistryService"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://pxe.obsidion.xyz/email-registry"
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

      const emailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
      let emailRegistryService
      if (!emailRegistryAddress) {
        emailRegistryService = new EmailRegistryService(admin, backendUrl, googleClientId)
      } else {
        emailRegistryService = new EmailRegistryService(
          admin,
          backendUrl,
          googleClientId,
          emailRegistryAddress,
        )
      }

      setEmailRegistryService(emailRegistryService)
    }
    initEmailService()
  }, [pxe])

  return { emailRegistryService, setEmailRegistryService }
}
