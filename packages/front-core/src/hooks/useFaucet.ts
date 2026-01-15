import { useCallback } from "react"
import { assert } from "ts-essentials"
import { TokenStorage, TransactionService, getEstTime } from "../backend"
import { FaucetActionEnum, TokenInTxService } from "src/types"
import { ContractName, ContractService, TokenService, QueueStatus, Token } from "@obsidion/sdk"
import { faucetAssets, getLogoForSymbol, getPriceForSymbol } from "src/utils"

export function useFaucet(tokenService: TokenService | null) {
  const getFaucet = useCallback(
    async (tokenType: string): Promise<Token | undefined> => {
      console.log("[useFaucet] ═══════════════════════════════════════════")
      console.log("[useFaucet] getFaucet starting...")
      console.log("[useFaucet] tokenType:", tokenType)
      console.log("[useFaucet] tokenService available:", !!tokenService)

      const transactionService = TransactionService.getInstance()

      if (!tokenService) {
        throw new Error("Token Service not available")
      }
      
      console.log("[useFaucet] Starting transaction tracking...")
      const newQueueId = await transactionService.startTrackingTx(
        FaucetActionEnum.FAUCET,
        await getEstTime(150000),
        tokenService,
      )
      console.log("[useFaucet] newQueueId:", newQueueId)

      try {
        // Store the last transaction hash for the faucet operations
        const asset = faucetAssets.find((asset) => {
          return asset.symbol === tokenType
        })

        assert(asset, "No Asset found")

        console.log("[useFaucet] asset found:", JSON.stringify(asset))
        console.log("[useFaucet] asset.amount:", asset.amount, "type:", typeof asset.amount)

        console.log("[useFaucet] Getting contract address for:", tokenType)
        const address = await ContractService.getInstance().getContractAddress(
          tokenType as ContractName,
        )

        assert(address, "No address found for the asset")
        console.log("[useFaucet] Contract address:", address.toString())

        const token = {
          address: address.toString(),
          name: asset.name,
          symbol: asset.symbol,
          decimals: asset.decimals,
        }
        console.log("[useFaucet] Token object:", JSON.stringify(token))

        console.log("[useFaucet] Calling tokenService.dripToken...")
        console.log("[useFaucet] - token:", JSON.stringify(token))
        console.log("[useFaucet] - amount:", asset.amount)
        console.log("[useFaucet] - isPublic: false")
        
        const result = await tokenService.dripToken(token, asset.amount, false)
        console.log("[useFaucet] dripToken returned, getting txHash...")
        
        const txHash = (await result.txHash).toString()
        console.log("[useFaucet] txHash:", txHash)

        console.log("[useFaucet] Adding token to storage...")
        await TokenStorage.get().addToken(token)

        const receivedTokens: TokenInTxService[] = []
        receivedTokens.push({
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          logo: getLogoForSymbol(token.symbol),
          amount: parseFloat(asset.amount),
          price: getPriceForSymbol(token.symbol),
        })

        transactionService.recordTransaction(newQueueId, txHash, FaucetActionEnum.FAUCET, {
          token: receivedTokens[0],
        })

        console.log("[useFaucet] Waiting for txPromise...")
        await result.txPromise
        console.log("[useFaucet] txPromise resolved!")

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)
        console.log("[useFaucet] Transaction completed successfully!")
        console.log("[useFaucet] ═══════════════════════════════════════════")

        return token
      } catch (error: any) {
        console.error("[useFaucet] ═══════════════════════════════════════════")
        console.error("[useFaucet] ERROR in getFaucet:", error?.message ?? error)
        console.error("[useFaucet] ERROR stack:", error?.stack)
        console.error("[useFaucet] ═══════════════════════════════════════════")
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
