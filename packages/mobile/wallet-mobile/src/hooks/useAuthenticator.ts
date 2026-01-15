import { useEffect, useState } from "react"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ObsidionAuthenticatorService,
  DevModeAuthenticatorService,
  createDevModeAuthenticatorService,
  MobilePasskeyAuthenticatorService,
  createMobilePasskeyAuthenticatorService,
  AUTH_TYPE,
  ObsidionWallet,
  DEFAULT_CONTRACTS,
  ContractService,
} from "@obsidion/sdk"
import {
  useAztecContext,
  useContractServiceContext,
  AccountStorage,
  NETWORK,
  NetworkStorage,
  DevModeAuthenticatorServiceStorageBrowser,
} from "@obsidion/front-core"
import { SecureKeys } from "@obsidion/react-native-keys"
import { PasskeyAPIMobile, PasskeyAuthenticatorServiceStorageMobile } from "../backend"

export const useAuthenticator = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { contractService, obsidionDeployer, getObsidionDeployer } = useContractServiceContext()
  const [devModeAuthenticatorService, setDevModeAuthenticatorService] =
    useState<DevModeAuthenticatorService | null>(null)
  const [mobilePasskeyAuthenticatorService, setMobilePasskeyAuthenticatorService] =
    useState<MobilePasskeyAuthenticatorService | null>(null)
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false)

  const [authenticatorService, setAuthenticatorService] = useState<
    ObsidionAuthenticatorService | undefined
  >(undefined)

  // Initialize DevMode authenticator service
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

  // Initialize MobilePasskey authenticator service (replaces EcdsaR256)
  useEffect(() => {
    const initMobilePasskeyAuthenticatorService = async () => {
      if (
        mobilePasskeyAuthenticatorService ||
        !contractService ||
        !obsidionWallet ||
        !obsidionDeployer
      )
        return

      // if (currentNetwork?.type === NETWORK.SANDBOX) {
      //   if (!obsidionDeployer) return
      // } else {
      //   if (!contractService) return
      // }

      const webauthnModuleAddress = await contractService.getContractAddress(
        DEFAULT_CONTRACTS.webauthnModule,
      )

      const service = createMobilePasskeyAuthenticatorService({
        storage: new PasskeyAuthenticatorServiceStorageMobile(),
        webauthnAPI: new PasskeyAPIMobile(),
        secureKeysAPI: SecureKeys,
        wallet: obsidionWallet,
        deployer: obsidionDeployer,
        moduleAddress: webauthnModuleAddress,
      })
      setMobilePasskeyAuthenticatorService(service)
    }

    initMobilePasskeyAuthenticatorService()
  }, [
    obsidionWallet,
    obsidionDeployer,
    contractService,
    currentNetwork,
    mobilePasskeyAuthenticatorService,
  ])

  // Initialize the authenticator service based on current account
  useEffect(() => {
    const initAuthenticatorService = async () => {
      if (!obsidionWallet) return
      // Wait for at least one authenticator service to be initialized
      if (!devModeAuthenticatorService && !mobilePasskeyAuthenticatorService) return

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
    mobilePasskeyAuthenticatorService,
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

    if (!obsidionDeployer) {
      obsidionDeployer = await getObsidionDeployer(obsidionWallet)
    }

    const contractService = ContractService.getInstance()

    if (authType === AUTH_TYPE.WEB_AUTHN) {
      // Use MobilePasskey authenticator (passkey + MSK)
      service =
        mobilePasskeyAuthenticatorService ??
        createMobilePasskeyAuthenticatorService({
          storage: new PasskeyAuthenticatorServiceStorageMobile(),
          webauthnAPI: new PasskeyAPIMobile(),
          secureKeysAPI: SecureKeys,
          wallet: obsidionWallet,
          deployer: obsidionDeployer,
          moduleAddress: await contractService.getContractAddress(DEFAULT_CONTRACTS.webauthnModule),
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
      // Fallback to DEV mode for unsupported auth types
      console.warn(
        `[useAuthenticator] Authentication type ${authType} not supported on mobile. Falling back to DEV mode.`,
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
