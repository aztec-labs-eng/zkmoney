import { useState, useEffect } from "react"
import { AddressStorage, LastJwkIdUpdateStorage } from "src/backend"
import { useNetworkContext } from "src/contexts"
import { getTestAccount } from "src/utils/testAccounts"
import { EmailRegistryService, getSponsoredFeePaymentMethod, JWK_UPDATE_INTERVAL, SponsoredFeePaymentMethod } from "@obsidion/kernel"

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
      const admin = await getTestAccount(pxe)
      const networkId = currentNetwork.id
      const paymentMethod : SponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(pxe)


      const emailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
      let emailRegistryService
      if (!emailRegistryAddress) {
        emailRegistryService = new EmailRegistryService(
          admin,
          backendUrl,
          googleClientId,
          networkId,
          undefined,
          paymentMethod,
        )
      } else {
        emailRegistryService = new EmailRegistryService(
          admin,
          backendUrl,
          googleClientId,
          networkId,
          emailRegistryAddress,
          paymentMethod,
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
