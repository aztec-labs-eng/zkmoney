import { useMemo } from "react"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import type { SponsoredPaylinkDeps } from "./sponsoredPaylink"

/** The five contexts every sponsored paylink call needs, or undefined until all are live. */
export function usePaylinkDeps(): SponsoredPaylinkDeps | undefined {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()
  return useMemo(
    () =>
      obsidionWallet && obsidionAccount && tokenService && teeSigner && contractService
        ? {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
            teeSigner,
          }
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, teeSigner, contractService],
  )
}
