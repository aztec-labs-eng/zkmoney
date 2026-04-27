import { useCallback } from "react"
import { assert } from "ts-essentials"
import { TransactionService, getEstTime } from "../backend"
import { TokenStorage } from "@obsidion/sdk"
import { FaucetActionEnum, TokenInTxService } from "src/types"
import {
  ContractName,
  ContractService,
  TokenBridgeService,
  QueueStatus,
  Token,
} from "@obsidion/sdk"
import { faucetAssets, getLogoForSymbol, getPriceForSymbol } from "src/utils"

export function useFaucet(bridgeService: TokenBridgeService | null) {
  const getFaucet = useCallback(
    async (tokenType: string): Promise<Token | undefined> => {
      const transactionService = TransactionService.getInstance()

      if (!bridgeService) {
        throw new Error("Bridge Service not available")
      }

      const newQueueId = await transactionService.startTrackingTx(
        FaucetActionEnum.FAUCET,
        await getEstTime(150000),
        bridgeService,
      )

      try {
        // Store the last transaction hash for the faucet operations
        const asset = faucetAssets.find((asset) => {
          return asset.symbol === tokenType
        })

        assert(asset, "No Asset found")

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

        const result = await bridgeService.dripToken(asset.amount)
        const txHash = (await result.txHash).toString()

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

        await result.txPromise

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)

        return token
      } catch (error: any) {
        transactionService.completeTransaction(
          newQueueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Failed to get faucet tokens",
        )
      }
    },
    [bridgeService],
  )

  return {
    getFaucet,
    faucetAssets,
  }
}
