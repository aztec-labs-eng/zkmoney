import { useEffect, useState } from "react"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  createDevModeAuthenticatorService,
  AUTH_TYPE,
  ObsidionWallet,
} from "@obsidion/sdk"
import {
  useAztecContext,
  useContractServiceContext,
  AccountStorage,
  NETWORK,
  NetworkStorage,
  DevModeAuthenticatorServiceStorageBrowser,
} from "@obsidion/front-core"

export const useAuthenticator = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { contractService, obsidionDeployer, getObsidionDeployer } = useContractServiceContext()
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)

  const [authenticatorService, setAuthenticatorService] = useState<
    ObsidionAuthenticatorService | undefined
  >(undefined)

  useEffect(() => {
    const initDevModeAuthenticatorService = async () => {
      if (devModeAuthenticatorService) return
      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const service = createDevModeAuthenticatorService({
        wallet: obsidionWallet,
        deployer: obsidionDeployer,
        browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
      })
      setDevModeAuthenticatorService(service)
    }

    initDevModeAuthenticatorService()
  }, [obsidionDeployer, contractService, currentNetwork, devModeAuthenticatorService])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!obsidionWallet || !devModeAuthenticatorService) return

      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (!currentAccount) return
      getAuthenticatorService(currentAccount.signKeyConfig.type, obsidionWallet, obsidionDeployer)
    }
    initAuthenticatorService()
  }, [
    devModeAuthenticatorService,
    obsidionWallet,
    currentNetwork,
    obsidionDeployer,
    contractService,
  ])

  async function getAuthenticatorService(
    authType: AUTH_TYPE,
    obsidionWallet: ObsidionWallet,
    obsidionDeployer?: BaseAccount,
  ) {
    let service

    const network = await NetworkStorage.get().getNetwork()
    if (network?.type === NETWORK.SANDBOX && !obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(obsidionWallet)
    }

    // Only support DEV mode for mobile
    if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService({
          wallet: obsidionWallet,
          deployer: obsidionDeployer,
          browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
        })
    } else {
      console.warn(
        `Authentication type ${authType} not supported on mobile. Falling back to DEV mode.`,
      )
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService({
          wallet: obsidionWallet,
          deployer: obsidionDeployer,
          browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
        })
    }
    setAuthenticatorService(service)
    return service
  }

  return {
    showUnlockModal,
    authenticatorService,
    getAuthenticatorService,
  }
}
