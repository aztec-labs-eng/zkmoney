import { createContext, ReactNode, useContext, useEffect, useState } from "react"
import { assert } from "ts-essentials"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractService, DEFAULT_CONTRACTS, OidcKeyRegistryService } from "@obsidion/sdk"
import { useAccountContext } from "./useAccountContext"
import { useAztecContext } from "./useAztecContext"

interface PaylinkRegistryContextProps {
  registryUrl: string
  oidcKeyRegistryService: OidcKeyRegistryService | null
  oidcKeyRegistryAddress: AztecAddress | null
  paylinkStorageUrl?: string
}

const PaylinkRegistryContext = createContext<PaylinkRegistryContextProps | undefined>(undefined)

/**
 * Thin provider exposing the on-chain `OidcKeyRegistry` surface that
 * paylink-by-email claim depends on (issuer-scoped JWK / aud validation). The
 * email↔address association feature was removed (ULT-79); this context is the
 * residual paylink-registry slice that survived.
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
  const [oidcKeyRegistryService, setOidcKeyRegistryService] = useState<OidcKeyRegistryService | null>(
    null,
  )
  const [oidcKeyRegistryAddress, setOidcKeyRegistryAddress] = useState<AztecAddress | null>(null)

  useEffect(() => {
    const init = async () => {
      if (!obsidionWallet || !obsidionAccount) return

      try {
        const contractAddress = await ContractService.getInstance().getContractAddress(
          DEFAULT_CONTRACTS.oidcKeyRegistry,
        )

        const service = new OidcKeyRegistryService(obsidionWallet, contractAddress || undefined)
        setOidcKeyRegistryService(service)
      } catch (err) {
        console.log("Error initializing PaylinkRegistry email service", err)
      }
    }
    init()
  }, [obsidionWallet, obsidionAccount, registryUrl])

  useEffect(() => {
    const fetchAddress = async () => {
      if (!oidcKeyRegistryService) return
      const address = await oidcKeyRegistryService.getContractAddress()
      if (!address) return
      setOidcKeyRegistryAddress(address)
    }
    fetchAddress()
  }, [oidcKeyRegistryService])

  const value: PaylinkRegistryContextProps = {
    registryUrl,
    oidcKeyRegistryService,
    oidcKeyRegistryAddress,
    paylinkStorageUrl,
  }

  return <PaylinkRegistryContext.Provider value={value}>{children}</PaylinkRegistryContext.Provider>
}

export const usePaylinkRegistryContext = (): PaylinkRegistryContextProps => {
  const context = useContext(PaylinkRegistryContext)
  assert(context, "usePaylinkRegistryContext must be used within a PaylinkRegistryProvider")
  return context
}
