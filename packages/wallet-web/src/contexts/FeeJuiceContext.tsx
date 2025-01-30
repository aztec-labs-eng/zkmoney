import { createContext, useContext, useState, useEffect } from "react"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { AztecAddress, AccountWalletWithSecretKey } from "@aztec/aztec.js"

interface FeeJuiceContextType {
  feeJuiceContract: FeeJuiceContract | null
  setFeeJuiceContract: (contract: FeeJuiceContract, account: AccountWalletWithSecretKey) => void
  getBalance: (address: AztecAddress) => Promise<bigint>
}

const FeeJuiceContext = createContext<FeeJuiceContextType>({
  feeJuiceContract: null,
  setFeeJuiceContract: () => {},
  getBalance: async () => 0n,
})

export function FeeJuiceProvider({ children }: { children: React.ReactNode }) {
  const [feeJuiceContract, setFeeJuiceContractState] = useState<FeeJuiceContract | null>(null)

  const setFeeJuiceContract = (
    contract: FeeJuiceContract,
    account: AccountWalletWithSecretKey,
  ) => {
    console.log("Setting FeeJuice contract in context:", {
      contractAddress: contract.address.toString(),
      accountAddress: account.getAddress().toString(),
    })
    setFeeJuiceContractState(contract)
  }

  // Add effect to track contract state changes
  useEffect(() => {
    console.log("FeeJuice contract state updated:", {
      isSet: !!feeJuiceContract,
      address: feeJuiceContract?.address?.toString(),
    })
  }, [feeJuiceContract])

  const getBalance = async (address: AztecAddress): Promise<bigint> => {
    console.log("Getting balance in FeeJuice context:", {
      forAddress: address.toString(),
      contractState: !!feeJuiceContract,
      contractAddress: feeJuiceContract?.address?.toString(),
    })

    if (!feeJuiceContract) {
      throw new Error("FeeJuice contract not initialized")
    }

    const balance = await feeJuiceContract.methods.balance_of_public(address).simulate()
    console.log("Balance retrieved:", balance.toString())
    return balance
  }

  return (
    <FeeJuiceContext.Provider value={{ feeJuiceContract, setFeeJuiceContract, getBalance }}>
      {children}
    </FeeJuiceContext.Provider>
  )
}

export function useFeeJuice() {
  const context = useContext(FeeJuiceContext)
  if (context === undefined) {
    throw new Error("useFeeJuice must be used within a FeeJuiceProvider")
  }
  return context
} 