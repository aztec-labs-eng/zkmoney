import { useState, useEffect } from "react"
import { AddressStorage, LastJwkIdUpdateStorage } from "src/backend"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { getObsidionDeployer } from "src/utils/obsidionDeployer"
import { EmailRegistryService, JWK_UPDATE_INTERVAL } from "@obsidion/kernel"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://registry.obsidion.xyz/email"
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

export const useEmail = (wait?: boolean) => {
  const { pxe, currentNetwork, isPXESynched, aztecNode } = useNetworkContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  const { kernelAccount } = useAccountContext()

  useEffect(() => {
    const initEmailService = async () => {
      if (!pxe || !currentNetwork || !isPXESynched || wait || !aztecNode) return

      try {
        const admin = await getObsidionDeployer(pxe, aztecNode)
        const networkId = currentNetwork.id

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
      } catch (error) {
        console.log("Error initializing email registry service", error)
      }
    }
    initEmailService()
  }, [pxe, aztecNode, isPXESynched, wait, currentNetwork])

  // periodical check if jwik isn't expired and update jwk if expired
  useEffect(() => {
    const checkJwikExpiration = async () => {
      if (!emailRegistryService) return

      await (async () => {
        const lastUpdate = await LastJwkIdUpdateStorage.getLastJwkIdUpdateCheck()
        if (!lastUpdate) return

        const now = Date.now()

        if (lastUpdate && now - lastUpdate > JWK_UPDATE_INTERVAL) {
          await emailRegistryService.checkAndUpdateJWK_ID(kernelAccount)
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(now)
        }
      })()
    }
    checkJwikExpiration()
  }, [emailRegistryService])

  return { emailRegistryService, setEmailRegistryService }
}
