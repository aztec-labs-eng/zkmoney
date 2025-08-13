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
  AccountCreateModalProvider,
  PaymentLinkProvider,
  IdentityProvider,
} from "./"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - UIConfigProvider: Manages UI state, theme, and configuration
 * - NetworkProvider: Manages PXE, Aztec node, and network connections
 * - ContractServiceProvider: Manages contract services and interactions
 */
export const ObsidionCoreProvider = ({ children }: { children: ReactNode }) => {
  return (
    <UIConfigProvider>
      <NetworkProvider>
        <ContractServiceProvider>{children}</ContractServiceProvider>
      </NetworkProvider>
    </UIConfigProvider>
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
 * - AccountCreateModalProvider: Manages account creation modal state
 * - PaymentLinkProvider: Manages payment link functionality
 */
export const ObsidionAppProvider = ({ children }: { children: ReactNode }) => {
  return (
    <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID}>
      <AccountProvider>
        <AssetProvider>
          <UserPreferencesProvider>
            <EmailProvider>
              <IdentityProvider>
                <AccountCreateModalProvider>
                  <PaymentLinkProvider>{children}</PaymentLinkProvider>
                </AccountCreateModalProvider>
              </IdentityProvider>
            </EmailProvider>
          </UserPreferencesProvider>
        </AssetProvider>
      </AccountProvider>
    </GoogleOAuthProvider>
  )
}
