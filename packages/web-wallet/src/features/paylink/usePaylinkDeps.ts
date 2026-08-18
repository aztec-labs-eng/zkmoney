import { useMemo } from "react"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import type { SponsoredPaylinkDeps } from "./sponsoredPaylink"

/**
 * Everything a sponsored paylink call needs, or undefined until all contexts are live —
 * `rollupAddress` hydrates one node call after the wallet, so the gate covers both.
 */
export function usePaylinkDeps(): SponsoredPaylinkDeps | undefined {
  const { obsidionWallet, rollupAddress } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()
  return useMemo(
    () =>
      obsidionWallet &&
      obsidionAccount &&
      tokenService &&
      teeSigner &&
      contractService &&
      rollupAddress
        ? {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
            teeSigner,
            rollupAddress,
          }
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, teeSigner, contractService, rollupAddress],
  )
}
