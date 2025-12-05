import { useEffect, useState } from "react"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  createDevModeAuthenticatorService,
  createEcdsaR256AuthenticatorService,
  EcdsaR256AuthenticatorService,
  AUTH_TYPE,
  ObsidionWallet,
  IEcdsaR256AuthenticatorServiceStorage,
  EcdsaR256PublicKeyData,
} from "@obsidion/sdk"
import {
  useAztecContext,
  useContractServiceContext,
  AccountStorage,
  NETWORK,
  NetworkStorage,
  DevModeAuthenticatorServiceStorageBrowser,
} from "@obsidion/front-core"
import { SecureEnclave } from "@obsidion/react-native-p256"

/**
 * Storage adapter for EcdsaR256 authenticator using AccountStorage
 */
class EcdsaR256AuthenticatorServiceStorageMobile implements IEcdsaR256AuthenticatorServiceStorage {
  async getEcdsaR256KeyForCurrentAccount(): Promise<EcdsaR256PublicKeyData | undefined> {
    const data = await AccountStorage.get().getEcdsaR256DataForCurrentAccount()
    if (!data || !data.publicKeyX || !data.publicKeyY) {
      return undefined
    }
    return data
  }

  async setEcdsaR256KeyForCurrentAccount(key: EcdsaR256PublicKeyData): Promise<void> {
    const currentAccount = await AccountStorage.get().getCurrentAccount()
    if (!currentAccount) {
      throw new Error("No current account found")
    }
    currentAccount.signKeyConfig.ecdsaR256Data = key
    await AccountStorage.get().updateAccount(currentAccount.completeAddress, currentAccount)
  }
}

export const useAuthenticator = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { contractService, obsidionDeployer, getObsidionDeployer } = useContractServiceContext()
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [ecdsaR256AuthenticatorService, setEcdsaR256AuthenticatorService] =
    useState<EcdsaR256AuthenticatorService | null>(null)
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
    const initEcdsaR256AuthenticatorService = async () => {
      if (ecdsaR256AuthenticatorService) return
      if (currentNetwork?.type === NETWORK.SANDBOX) {
        if (!obsidionDeployer) return
      } else {
        if (!contractService) return
      }
      const service = createEcdsaR256AuthenticatorService({
        storage: new EcdsaR256AuthenticatorServiceStorageMobile(),
        secureEnclaveAPI: SecureEnclave,
        wallet: obsidionWallet,
        deployer: obsidionDeployer,
      })
      setEcdsaR256AuthenticatorService(service)
    }

    initEcdsaR256AuthenticatorService()
  }, [obsidionDeployer, contractService, currentNetwork, ecdsaR256AuthenticatorService])

  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!obsidionWallet) return
      // Wait for at least one authenticator service to be initialized
      if (!devModeAuthenticatorService && !ecdsaR256AuthenticatorService) return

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
    ecdsaR256AuthenticatorService,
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
    let service: ObsidionAuthenticatorService | undefined

    const network = await NetworkStorage.get().getNetwork()
    if (network?.type === NETWORK.SANDBOX && !obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(obsidionWallet)
    }

    if (authType === AUTH_TYPE.ECDSA_R256) {
      // Use EcdsaR256 authenticator for FaceID/TouchID
      service =
        ecdsaR256AuthenticatorService ??
        createEcdsaR256AuthenticatorService({
          storage: new EcdsaR256AuthenticatorServiceStorageMobile(),
          secureEnclaveAPI: SecureEnclave,
          wallet: obsidionWallet,
          deployer: obsidionDeployer,
        })
    } else if (authType === AUTH_TYPE.DEV) {
      // Use DEV mode authenticator
      service =
        devModeAuthenticatorService ??
        createDevModeAuthenticatorService({
          wallet: obsidionWallet,
          deployer: obsidionDeployer,
          browserStorage: new DevModeAuthenticatorServiceStorageBrowser(),
        })
    } else {
      console.warn(
        `Authentication type ${authType} not fully supported on mobile. Falling back to DEV mode.`,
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
