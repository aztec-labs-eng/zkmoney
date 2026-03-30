import { useCallback, useState } from "react"
import { ASSET_CONSTANTS } from "src/utils"
import { useAssetContext } from "src/contexts"
import { useFaucet } from "./useFaucet"
import { ContractService } from "@obsidion/sdk"

/**
 * Orchestrates the faucet flow: request tokens, reload assets + transactions.
 * Extracts the faucet logic from HomeScreen.
 */
export function useFaucetFlow() {
  const { loadAssets, bridgeService } = useAssetContext()
  const { getFaucet } = useFaucet(bridgeService)
  const [isFauceting, setIsFauceting] = useState(false)
  const [faucetError, setFaucetError] = useState<string | null>(null)

  const requestFaucet = useCallback(async (): Promise<boolean> => {
    if (isFauceting) return false

    setIsFauceting(true)
    setFaucetError(null)
    try {
      const result = await getFaucet("USDC")

      if (result) {
        const usdc = ASSET_CONSTANTS.USDC
        const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")

        if (usdcAddr) {
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: usdcAddr.toString(),
                symbol: usdc.symbol,
                decimals: usdc.decimals,
                name: usdc.name,
              },
            ],
          })
        }
        return true
      } else {
        setFaucetError("Faucet request failed")
        return false
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Unknown error"
      setFaucetError(msg)
      return false
    } finally {
      setIsFauceting(false)
    }
  }, [isFauceting, getFaucet, loadAssets])

  return { requestFaucet, isFauceting, faucetError }
}
