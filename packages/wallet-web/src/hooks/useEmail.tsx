import { useState, useEffect } from "react"
import { AddressStorage, LastJwkIdUpdateStorage } from "src/backend"
import { useAccountContext, useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import { ContractService, EmailRegistryService, JWK_UPDATE_INTERVAL } from "@obsidion/kernel"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://registry.obsidion.xyz/email"
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

export const useEmail = () => {
  const { pxe, currentNetwork, isPXESynched, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  const { kernelAccount } = useAccountContext()

  useEffect(() => {
    const initEmailService = async () => {
      if (!pxe || !currentNetwork || !isPXESynched || !aztecNode || !obsidionDeployer) return

      try {
        const admin = obsidionDeployer
        if (!admin) return

        const networkId = currentNetwork.id

        // const emailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
        const emailRegistryAddress = await ContractService.getInstance().getContractAddress(
          "emailRegistry",
        )
        console.log("emailRegistryAddress: ", emailRegistryAddress)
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
  }, [pxe, aztecNode, isPXESynched, currentNetwork, obsidionDeployer])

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
