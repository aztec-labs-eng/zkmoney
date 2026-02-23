import { createContext, useContext, ReactNode } from "react"
import { assert } from "ts-essentials"
import { useContractService } from "src/hooks"
import { IContractServiceStorage, ContractServiceOptions } from "@obsidion/sdk"

type ContractServiceContextProps = ReturnType<typeof useContractService>

const ContractServiceContext = createContext<ContractServiceContextProps | undefined>(undefined)
ContractServiceContext.displayName = "ContractServiceContext"

export const ContractServiceProvider = ({
  children,
  storage,
  options,
}: {
  children: ReactNode
  storage: IContractServiceStorage
  options: ContractServiceOptions
}) => {
  const contractService = useContractService(storage, options)

  return (
    <ContractServiceContext.Provider value={contractService}>
      {children}
    </ContractServiceContext.Provider>
  )
}

export const useContractServiceContext = (): ContractServiceContextProps => {
  const context = useContext(ContractServiceContext)
  assert(context, "useContractServiceContext must be used within a ContractServiceProvider")
  return context
}
