import { ReactNode } from "react"
import {
  UIConfigProvider,
  UseWindowDimensions,
  UseThemeSystem,
  AztecProvider,
  ContractServiceProvider,
  AccountProvider,
  AssetProvider,
  UserPreferencesProvider,
  EmailProvider,
  IdentityProvider,
  useContractServiceContext,
} from "./"
import { IStorageAdapter, NetworkStorageConfig } from "src/backend"
import { IContractServiceStorage, ContractServiceOptions } from "@obsidion/sdk"
import { UseAuthenticator, UseAssetOptions } from "src/hooks"
import { StorageProvider, useStorageContext } from "./useStorageContext"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - UIConfigProvider: Manages UI state, theme, and configuration
 * - AztecProvider: Manages PXE, Aztec node, and network connections
 * - ContractServiceProvider: Manages contract services and interactions
 */
export const ObsidionCoreProvider = ({
  children,
  networkConfig,
  storageAdapter,
  contractServiceStorage,
  contractServiceOptions,
  useWindowDimensions,
  useThemeSystem,
  isTestAccount,
}: {
  children: ReactNode
  networkConfig: NetworkStorageConfig
  storageAdapter: IStorageAdapter
  contractServiceStorage: IContractServiceStorage
  contractServiceOptions: ContractServiceOptions
  useWindowDimensions: UseWindowDimensions
  useThemeSystem: UseThemeSystem
  isTestAccount?: boolean
}) => {
  return (
    <UIConfigProvider useWindowDimensions={useWindowDimensions} useThemeSystem={useThemeSystem}>
      <StorageProvider networkConfig={networkConfig} storageAdapter={storageAdapter}>
        <ObsidionCoreProviderInner
          contractServiceStorage={contractServiceStorage}
          contractServiceOptions={contractServiceOptions}
          isTestAccount={isTestAccount}
        >
          {children}
        </ObsidionCoreProviderInner>
      </StorageProvider>
    </UIConfigProvider>
  )
}

const ObsidionCoreProviderInner = ({
  children,
  contractServiceStorage,
  contractServiceOptions,
  isTestAccount,
}: {
  children: ReactNode
  contractServiceStorage: IContractServiceStorage
  contractServiceOptions: ContractServiceOptions
  isTestAccount?: boolean
}) => {
  const { storageAdapter } = useStorageContext()
  if (!storageAdapter) return null
  return (
    <AztecProvider isTestAccount={isTestAccount}>
      <ContractServiceProvider storage={contractServiceStorage} options={contractServiceOptions}>
        {children}
      </ContractServiceProvider>
    </AztecProvider>
  )
}

/**
 * ObsidionAppProvider wraps all the application-level providers:
 * - GoogleOAuthProvider: Google OAuth integration
 * - AccountProvider: Manages user accounts and wallet state
 * - AssetProvider: Manages token assets and balances
 * - UserPreferencesProvider: Manages user preferences and settings
 * - EmailProvider: Manages email-related functionality
 * - IdentityProvider: Manages identity and authentication
 */
export const ObsidionAppProvider = ({
  children,
  registryUrl,
  paylinkStorageUrl,
  useAuthenticator,
  assetOptions,
}: {
  children: ReactNode
  registryUrl: string
  paylinkStorageUrl?: string
  useAuthenticator: UseAuthenticator
  assetOptions?: UseAssetOptions
}) => {
  const { contractService } = useContractServiceContext()
  if (!contractService) return null

  return (
    <AccountProvider useAuthenticator={useAuthenticator}>
      <AssetProvider assetOptions={assetOptions}>
        <UserPreferencesProvider>
          <EmailProvider registryUrl={registryUrl} paylinkStorageUrl={paylinkStorageUrl}>
            <IdentityProvider>{children}</IdentityProvider>
            {/* {children} */}
          </EmailProvider>
        </UserPreferencesProvider>
      </AssetProvider>
    </AccountProvider>
  )
}
