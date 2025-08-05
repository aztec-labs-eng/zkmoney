import { useCallback, useState } from "react"
import { assert } from "ts-essentials"
import { TokenStorage, UnifiedTransactionManager } from "../backend"
import { FaucetActionEnum, TokenInTxService } from "src/types"
import { ContractName, ContractService, TokenService, QueueStatus } from "@obsidion/sdk"
import { useServiceStatus } from "./useServiceStatus"
import { faucetAssets, getLogoForSymbol, getPriceForSymbol } from "src/utils/faucet"

export function useFaucet(tokenService: TokenService | null) {
  const [queueId, setQueueId] = useState<string | null>(null)

  // Use the service status hook to listen to TokenService events
  useServiceStatus(tokenService, queueId)

  const getFaucet = useCallback(
    async (tokenType: string): Promise<void> => {
      console.log("deployAndFaucet...")

      const transactionManager = UnifiedTransactionManager.getInstance()

      try {
        // Store the last transaction hash for the faucet operations
        const asset = faucetAssets.find((asset) => {
          return asset.symbol === tokenType
        })

        assert(asset, "No Asset found")

        console.log("asset in deployAndFaucet: ", asset)

        const address = await ContractService.getInstance().getContractAddress(
          tokenType as ContractName,
        )

        assert(address, "No address found for the asset")

        const token = {
          address: address.toString(),
          name: asset.name,
          symbol: asset.symbol,
          decimals: asset.decimals,
        }

        if (!tokenService) {
          throw new Error("Token Service not available")
        }

        const newQueueId = transactionManager.startTrackingTx(FaucetActionEnum.FAUCET, 150000)
        setQueueId(newQueueId)

        const result = await tokenService.dripToken(token, asset.amount, false)
        const txHash = (await result.txHash).toString()

        console.log("TokenStorage.addToken(token)..")
        // Just add the token globally, no longer to the account specifically
        TokenStorage.addToken(token)

        const receivedTokens: TokenInTxService[] = []
        // Add to list of received tokens
        receivedTokens.push({
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          logo: getLogoForSymbol(token.symbol),
          amount: parseFloat(asset.amount),
          price: getPriceForSymbol(token.symbol),
        })

        console.log("receivedTokens in useFaucet: ", receivedTokens[0])

        transactionManager.recordTransaction(newQueueId, txHash, FaucetActionEnum.FAUCET, {
          token: receivedTokens[0],
        })

        await result.txPromise

        transactionManager.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)
      } catch (error) {
        console.error("Error in getFaucet:", error)
        if (queueId) {
          transactionManager.completeTransaction(
            queueId,
            QueueStatus.FAILED,
            error instanceof Error ? error.message : "Failed to get faucet tokens",
          )
        }
      }
    },
    [tokenService, queueId],
  )

  return {
    getFaucet,
    faucetAssets,
  }
}
