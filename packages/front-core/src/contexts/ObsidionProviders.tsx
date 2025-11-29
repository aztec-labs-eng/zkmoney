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
  ObsidionBridgeProvider,
} from "./"
import { IStorageAdapter } from "src/backend"
import { IContractServiceStorage } from "@obsidion/sdk"
import { UseAuthenticator, UseCommunicator } from "src/hooks"
import { StorageProvider, useStorageContext } from "./useStorageContext"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - UIConfigProvider: Manages UI state, theme, and configuration
 * - AztecProvider: Manages PXE, Aztec node, and network connections
 * - ContractServiceProvider: Manages contract services and interactions
 */
export const ObsidionCoreProvider = ({
  children,
  env,
  storageAdapter,
  contractServiceStorage,
  useHardcodedArtifact,
  useLocalArtifactForToken,
  useWindowDimensions,
  useThemeSystem,
}: {
  children: ReactNode
  env: string
  storageAdapter: IStorageAdapter
  contractServiceStorage: IContractServiceStorage
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
  useWindowDimensions: UseWindowDimensions
  useThemeSystem: UseThemeSystem
}) => {
  return (
    <UIConfigProvider useWindowDimensions={useWindowDimensions} useThemeSystem={useThemeSystem}>
      <StorageProvider env={env} storageAdapter={storageAdapter}>
        <ObsidionCoreProviderInner
          contractServiceStorage={contractServiceStorage}
          useHardcodedArtifact={useHardcodedArtifact}
          useLocalArtifactForToken={useLocalArtifactForToken}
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
  useHardcodedArtifact,
  useLocalArtifactForToken,
}: {
  children: ReactNode
  contractServiceStorage: IContractServiceStorage
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
}) => {
  const { storageAdapter } = useStorageContext()
  if (!storageAdapter) return null
  return (
    <AztecProvider>
      <ContractServiceProvider
        storage={contractServiceStorage}
        useHardcodedArtifact={useHardcodedArtifact}
        useLocalArtifactForToken={useLocalArtifactForToken}
      >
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
  googleClientId,
  useAuthenticator,
  useCommunicator,
}: {
  children: ReactNode
  registryUrl: string
  googleClientId: string
  useAuthenticator: UseAuthenticator
  useCommunicator: UseCommunicator
}) => {
  const { contractService } = useContractServiceContext()
  if (!contractService) return null

  return (
    //  <GoogleOAuthProvider clientId={googleClientId}>
    // <ObsidionBridgeProvider isPopup={false}>
    <AccountProvider useAuthenticator={useAuthenticator} useCommunicator={useCommunicator}>
      <AssetProvider useCommunicator={useCommunicator}>
        <UserPreferencesProvider>
          <EmailProvider registryUrl={registryUrl} googleClientId={googleClientId}>
            {/* <IdentityProvider>{children}</IdentityProvider> */}
            {children}
          </EmailProvider>
        </UserPreferencesProvider>
      </AssetProvider>
    </AccountProvider>
    // </ObsidionBridgeProvider>
    // </GoogleOAuthProvider>
  )
}
