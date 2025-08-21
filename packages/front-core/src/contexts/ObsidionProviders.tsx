import { ReactNode } from "react"
import { GoogleOAuthProvider } from "@react-oauth/google"
import {
  UIConfigProvider,
  NetworkProvider,
  ContractServiceProvider,
  AccountProvider,
  AssetProvider,
  UserPreferencesProvider,
  EmailProvider,
  IdentityProvider,
} from "./"
import { UseAuthenticator, UseCommunicator } from "src/hooks"
import { StorageProvider, useStorageContext } from "./useStorageContext"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - UIConfigProvider: Manages UI state, theme, and configuration
 * - NetworkProvider: Manages PXE, Aztec node, and network connections
 * - ContractServiceProvider: Manages contract services and interactions
 */
export const ObsidionCoreProvider = ({
  children,
  env,
  useHardcodedArtifact,
  useLocalArtifactForToken,
}: {
  children: ReactNode
  env: string
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
}) => {
  return (
    <UIConfigProvider>
      <StorageProvider env={env}>
        <ObsidionCoreProviderInner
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
  useHardcodedArtifact,
  useLocalArtifactForToken,
}: {
  children: ReactNode
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
}) => {
  const { storageInitialized } = useStorageContext()
  if (!storageInitialized) return null
  return (
    <NetworkProvider>
      <ContractServiceProvider
        useHardcodedArtifact={useHardcodedArtifact}
        useLocalArtifactForToken={useLocalArtifactForToken}
      >
        {children}
      </ContractServiceProvider>
    </NetworkProvider>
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
  return (
    <GoogleOAuthProvider clientId={googleClientId}>
      <AccountProvider useAuthenticator={useAuthenticator} useCommunicator={useCommunicator}>
        <AssetProvider useCommunicator={useCommunicator}>
          <UserPreferencesProvider>
            <EmailProvider registryUrl={registryUrl} googleClientId={googleClientId}>
              <IdentityProvider>{children}</IdentityProvider>
            </EmailProvider>
          </UserPreferencesProvider>
        </AssetProvider>
      </AccountProvider>
    </GoogleOAuthProvider>
  )
}
