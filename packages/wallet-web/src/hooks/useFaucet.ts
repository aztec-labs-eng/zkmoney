import { useCallback } from "react"
import { assert } from "ts-essentials"
import { TokenStorage, TransactionService } from "../backend"
import { FaucetActionEnum, TokenInTxService } from "src/types"
import { ContractName, ContractService, TokenService, QueueStatus, Token } from "@obsidion/sdk"
import { faucetAssets, getLogoForSymbol, getPriceForSymbol } from "src/utils"

export function useFaucet(tokenService: TokenService | null) {
  // Service status tracking is now handled automatically by TransactionService

  const getFaucet = useCallback(
    async (tokenType: string): Promise<Token | undefined> => {
      console.log("deployAndFaucet...")

      const transactionService = TransactionService.getInstance()

      if (!tokenService) {
        throw new Error("Token Service not available")
      }

      const newQueueId = transactionService.startTrackingTx(
        FaucetActionEnum.FAUCET,
        150000,
        tokenService,
      )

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

        transactionService.recordTransaction(newQueueId, txHash, FaucetActionEnum.FAUCET, {
          token: receivedTokens[0],
        })

        await result.txPromise

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)

        console.log("returning token in getFaucet...")
        return token
      } catch (error) {
        console.error("Error in getFaucet:", error)
        transactionService.completeTransaction(
          newQueueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Failed to get faucet tokens",
        )
      }
    },
    [tokenService],
  )

  return {
    getFaucet,
    faucetAssets,
  }
}
