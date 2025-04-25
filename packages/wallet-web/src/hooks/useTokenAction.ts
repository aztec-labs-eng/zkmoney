import { AccountWallet, AztecAddress, FieldsOf, TxReceipt } from "@aztec/aztec.js"
import { useState } from "react"
import { TokenService, TokenTransactionResult } from "src/backend"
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

  const sendToken = async (
    token: Token,
    to: string,
    amount: string,
    pub: boolean,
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

      const sentTx = await tokenService.sendToken(token, AztecAddress.fromString(to), amount, pub)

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

  const shieldToken = async (
    token: Token,
    to: string,
    amount: string,
  ): Promise<TokenTransactionResult | undefined> => {
    if (!tokenService) return

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.")
      return
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      setIsLoading(true)

      const sentTx = await tokenService.shieldToken(token, AztecAddress.fromString(to), amount)
      console.log("sentTx: ", sentTx)

      setSendTxHash(sentTx.txHash.toString())
      return sentTx
    } catch (err: unknown) {
      console.log("err: ", err)
      setError("Something went wrong")
    } finally {
      setIsLoading(false)
    }
  }

  const unshieldToken = async (
    token: Token,
    to: string,
    amount: string,
    sender?: AccountWallet,
  ): Promise<TokenTransactionResult | undefined> => {
    if (!tokenService) return

    if (!validateAddress(to)) {
      setError("Invalid recipient address.")
      return
    }

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.")
      return
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      setIsLoading(true)

      const sentTx = await tokenService.unshieldToken(
        token,
        AztecAddress.fromString(to),
        amount,
        sender,
      )
      setSendTxHash(sentTx.txHash.toString())
      return sentTx
    } catch (err: unknown) {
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
    shieldToken,
    unshieldToken,
  }
}
