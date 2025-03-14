import { useState, useEffect } from "react"
import { AddressStorage, NetworkStorage, LastJwkIdUpdateStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getTestAccounts } from "src/utils/testAccounts"
import { EmailRegistryService, JWK_UPDATE_INTERVAL } from "@obsidion/kernel"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://registry.obsidion.xyz/email"
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

export const useEmail = (wait?: boolean) => {
  const { pxe, currentNetwork } = useNetworkContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  useEffect(() => {
    const initEmailService = async () => {
      if (!pxe || !currentNetwork || wait) return
      const admin = await getTestAccounts(pxe)
      const networkId = currentNetwork?.id
      console.log("backendUrl:", backendUrl)
      console.log("networkId: ", networkId)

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
  }, [pxe, wait, currentNetwork])

  // periodical check if jwik isn't expired and update jwk if expired
  useEffect(() => {
    const checkJwikExpiration = async () => {
      if (!emailRegistryService) return

      await (async () => {
        const lastUpdate = await LastJwkIdUpdateStorage.getLastJwkIdUpdateCheck()
        if (!lastUpdate) return

        const now = Date.now()

        if (lastUpdate && now - lastUpdate > JWK_UPDATE_INTERVAL) {
          await emailRegistryService.checkAndUpdateJWK_ID()
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(now)
        }
      })()
    }
    checkJwikExpiration()
  }, [emailRegistryService])

  return { emailRegistryService, setEmailRegistryService }
}
