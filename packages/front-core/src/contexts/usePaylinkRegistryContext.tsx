import { createContext, ReactNode, useContext, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, EmailRegistryService } from "@obsidion/sdk"
import { NetworkStorage } from "src/core"
import { useAccountContext } from "./useAccountContext"
import { useAztecContext } from "./useAztecContext"

interface PaylinkRegistryContextProps {
  registryUrl: string
  emailRegistryService: EmailRegistryService | null
  emailRegistryAddress: AztecAddress | null
  paylinkStorageUrl?: string
}

const PaylinkRegistryContext = createContext<PaylinkRegistryContextProps | undefined>(undefined)

/**
 * Thin provider exposing only the on-chain `EmailRegistry` surface that
 * paylink-by-email claim depends on (JWK / aud validation, address resolution
 * by email hash). The account ↔ email binding feature was removed; this
 * context is the residual paylink-registry slice that survived.
 */
export const PaylinkRegistryProvider = ({
  children,
  registryUrl,
  paylinkStorageUrl,
}: {
  children: ReactNode
  registryUrl: string
  paylinkStorageUrl?: string
}) => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  const [emailRegistryAddress, setEmailRegistryAddress] = useState<AztecAddress | null>(null)

  useEffect(() => {
    const init = async () => {
      if (!obsidionWallet || !obsidionAccount) return

      try {
        const networkId = (await NetworkStorage.get().getNetwork()).id
        const contractAddress = await ContractService.getInstance().getContractAddress(
          DEFAULT_CONTRACTS.oidcKeyRegistry,
        )

        const service = new EmailRegistryService(
          obsidionWallet,
          registryUrl,
          networkId,
          contractAddress || undefined,
        )
        setEmailRegistryService(service)
      } catch (err) {
        console.log("Error initializing PaylinkRegistry email service", err)
      }
    }
    init()
  }, [obsidionWallet, obsidionAccount, registryUrl])

  useEffect(() => {
    const fetchAddress = async () => {
      if (!emailRegistryService) return
      const address = await emailRegistryService.getContractAddress()
      if (!address) return
      setEmailRegistryAddress(address)
    }
    fetchAddress()
  }, [emailRegistryService])

  const value: PaylinkRegistryContextProps = {
    registryUrl,
    emailRegistryService,
    emailRegistryAddress,
    paylinkStorageUrl,
  }

  return <PaylinkRegistryContext.Provider value={value}>{children}</PaylinkRegistryContext.Provider>
}

export const usePaylinkRegistryContext = (): PaylinkRegistryContextProps => {
  const context = useContext(PaylinkRegistryContext)
  assert(context, "usePaylinkRegistryContext must be used within a PaylinkRegistryProvider")
  return context
}
