import { ReactNode } from "react"
import {
  AztecProvider,
  ContractServiceProvider,
  AccountProvider,
  AssetProvider,
  useContractServiceContext,
  OidcKeyRegistryProvider,
} from "./"
import type { IContractServiceStorage, ContractServiceOptions } from "@obsidion/sdk"
import type { IStorageAdapter, NetworkStorageConfig } from "src/core"
import type { UseAuthenticator, UseAssetOptions } from "src/hooks"
import type { FrozenRestoreDeriver } from "../hooks/useAccount"
import { StorageProvider, useStorageContext } from "./useStorageContext"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - AztecProvider: Manages PXE, Aztec node, and network connections
 * - ContractServiceProvider: Manages contract services and interactions
 */
export const ObsidionCoreProvider = ({
  children,
  networkConfig,
  storageAdapter,
  contractServiceStorage,
  contractServiceOptions,
  isTestAccount,
}: {
  children: ReactNode
  networkConfig: NetworkStorageConfig
  storageAdapter: IStorageAdapter
  contractServiceStorage: IContractServiceStorage
  contractServiceOptions: ContractServiceOptions
  isTestAccount?: boolean
}) => {
  return (
    <StorageProvider networkConfig={networkConfig} storageAdapter={storageAdapter}>
      <ObsidionCoreProviderInner
        contractServiceStorage={contractServiceStorage}
        contractServiceOptions={contractServiceOptions}
        isTestAccount={isTestAccount}
      >
        {children}
      </ObsidionCoreProviderInner>
    </StorageProvider>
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
 * - AccountProvider: Manages user accounts and wallet state
 * - AssetProvider: Manages token assets and balances
 * - PaylinkRegistryProvider: Exposes the on-chain EmailRegistry surface that
 *   paylink-by-email claim depends on (JWK / aud validation, address
 *   resolution by email hash). The account ↔ email binding feature was
 *   removed; this provider is the residual paylink-registry slice that
 *   survived.
 */
export const ObsidionAppProvider = ({
  children,
  registryUrl,
  useAuthenticator,
  assetOptions,
  frozenRestoreDeriver,
}: {
  children: ReactNode
  registryUrl: string
  useAuthenticator: UseAuthenticator
  assetOptions?: UseAssetOptions
  frozenRestoreDeriver?: FrozenRestoreDeriver
}) => {
  const { contractService } = useContractServiceContext()
  if (!contractService) return null

  return (
    <AccountProvider useAuthenticator={useAuthenticator} frozenRestoreDeriver={frozenRestoreDeriver}>
      <AssetProvider assetOptions={assetOptions}>
        <OidcKeyRegistryProvider registryUrl={registryUrl}>{children}</OidcKeyRegistryProvider>
      </AssetProvider>
    </AccountProvider>
  )
}
