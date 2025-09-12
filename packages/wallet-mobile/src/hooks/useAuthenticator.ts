import { useEffect, useState } from "react"
import { AccountWallet, AztecNode, PXE } from "@aztec/aztec.js"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  createDevModeAuthenticatorService,
  AUTH_TYPE,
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
  const { pxe, aztecNode, currentNetwork } = useAztecContext()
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
        deployer: obsidionDeployer,
        browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
      })
      setDevModeAuthenticatorService(service)
    }

    initDevModeAuthenticatorService()
  }, [obsidionDeployer, contractService, currentNetwork, devModeAuthenticatorService])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!pxe || !aztecNode || !devModeAuthenticatorService) return

      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (!currentAccount) return
      getAuthenticatorService(currentAccount.signKeyConfig.type, pxe, aztecNode, obsidionDeployer)
    }
    initAuthenticatorService()
  }, [
    devModeAuthenticatorService,
    pxe,
    aztecNode,
    currentNetwork,
    obsidionDeployer,
    contractService,
  ])

  async function getAuthenticatorService(
    authType: AUTH_TYPE,
    pxe: PXE,
    aztecNode: AztecNode,
    obsidionDeployer?: AccountWallet,
  ) {
    let service

    const network = await NetworkStorage.get().getNetwork()
    if (network?.type === NETWORK.SANDBOX && !obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(pxe, aztecNode)
    }

    // Only support DEV mode for mobile
    if (authType === AUTH_TYPE.DEV) {
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService({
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
