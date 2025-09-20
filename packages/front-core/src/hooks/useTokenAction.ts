import { useState } from "react"
import { AztecAddress } from "@aztec/aztec.js"
import { Visibility, getPaymentOptions, TokenService, TokenTransactionResult } from "@obsidion/sdk"
import { TokenStorage } from "src/backend"
import { Token } from "src/types"

export const useTokenAction = (tokenService: TokenService | null) => {
  const [sendTxHash, setSendTxHash] = useState<string | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const validateAddress = (address: string): boolean => {
    try {
      AztecAddress.fromString(address)
      return true
    } catch {
      return false
    }
  }

  const validateAmount = (amount: string): boolean => {
    return !Number.isNaN(Number(amount)) && Number(amount) > 0
  }

  const addToken = async (address: string) => {
    console.log("Adding token...", address)
    if (!tokenService) {
      console.error("Token Service not found")
      throw new Error("Token Service not available")
    }

    try {
      const tokenInfo = await tokenService.fetchTokenInformation(address)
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
    sourceView: Visibility,
    destinationView: Visibility,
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

      const paymentOptions = await getPaymentOptions(tokenService.userWallet.getAddress(), false)

      const sentTx = await tokenService.sendToken(
        token,
        AztecAddress.fromString(to),
        amount,
        sourceView as Visibility,
        destinationView as Visibility,
        undefined,
        paymentOptions,
      )

      console.log("sentTx: ", sentTx)

      setSendTxHash(sentTx.txHash.toString())
      return sentTx
    } catch (err) {
      console.log("err: ", err)
      setError("Something went wrong")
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
