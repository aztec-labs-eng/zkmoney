import { useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TokenService, TokenTransactionResult } from "@obsidion/sdk"
import { TokenStorage } from "src/core"
import type { Token } from "src/types"
import { validateAddress, validateAmount } from "src/utils"

export const useTokenAction = (tokenService: TokenService | null) => {
  const [sendTxHash, setSendTxHash] = useState<string | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const addToken = async (address: string) => {
    console.log("Adding token...", address)
    if (!tokenService) {
      console.error("Token Service not found")
      throw new Error("Token Service not available")
    }

    try {
      const tokenInfo = await tokenService.fetchTokenInformation()
      if (!tokenInfo) {
        console.error("Token information not found")
        throw new Error("Token information not found")
      }

      // Add the token globally
      await TokenStorage.get().addToken({
        address,
        name: tokenInfo.name,
        symbol: tokenInfo.symbol,
        decimals: tokenInfo.decimals,
      })
    } catch (error) {
      console.error("Error adding token:", error)
      throw error
    }
  }

  const sendToken = async (
    token: Token,
    to: string,
    amount: string,
    opts?: { operationId?: string },
  ): Promise<TokenTransactionResult | undefined> => {
    if (!tokenService) return

    if (!validateAddress(to)) {
      setError("Invalid recipient address.")
      return
    }

    if (!validateAmount(amount)) {
      setError("Invalid amount.")
      return
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      setIsLoading(true)

      // U1 (async-send): forward the caller-supplied `operationId` so
      // `proving-progress` stage events fire under the right scope and the
      // synth-row bridge in `TxLifecycleService` can correlate them.
      const sentTx = await tokenService.sendToken(
        AztecAddress.fromString(to),
        amount,
        opts?.operationId !== undefined ? { operationId: opts.operationId } : undefined,
      )

      // console.log("sentTx: ", sentTx)

      setSendTxHash(sentTx.txHash.toString())
      return sentTx
    } catch (err) {
      console.log("err: ", err)
      setError(err instanceof Error ? err.message : "Something went wrong")
    } finally {
      setIsLoading(false)
    }
  }

  return {
    sendTxHash,
    isLoading,
    error,
    setError,
    setSendTxHash,
    sendToken,
    addToken,
  }
}
