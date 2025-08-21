import { createContext, useContext, ReactNode } from "react"
import { assert } from "ts-essentials"
import { useContractService } from "src/hooks"
import { useNetworkContext } from "src/contexts"

type ContractServiceContextProps = ReturnType<typeof useContractService>

const ContractServiceContext = createContext<ContractServiceContextProps | undefined>(undefined)
ContractServiceContext.displayName = "ContractServiceContext"

export const ContractServiceProvider = ({
  children,
  useHardcodedArtifact,
  useLocalArtifactForToken,
}: {
  children: ReactNode
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
}) => {
  const contractService = useContractService(useHardcodedArtifact, useLocalArtifactForToken)
  const { currentNetwork } = useNetworkContext()

  return (
    <ContractServiceContext.Provider value={contractService}>
      {children}
      {/* <TestnetResetConfirmation
        isOpen={contractService.resetConfirmation.isOpen}
        onConfirm={contractService.handleResetConfirm}
        onCancel={contractService.handleResetCancel}
        networkName={currentNetwork?.name || "testnet"}
        resetType={contractService.resetConfirmation.type}
        resetMessage={
          contractService.resetConfirmation.type === "minor"
            ? "This will reset all local data including accounts, balances, transaction history, and configurations."
            : contractService.resetConfirmation.type === "patch"
            ? "Some contracts have been updated. This will reset affected data to ensure compatibility."
            : undefined
        }
      /> */}
    </ContractServiceContext.Provider>
  )
}

export const useContractServiceContext = (): ContractServiceContextProps => {
  const context = useContext(ContractServiceContext)
  assert(context, "useContractServiceContext must be used within a ContractServiceProvider")
  return context
}
