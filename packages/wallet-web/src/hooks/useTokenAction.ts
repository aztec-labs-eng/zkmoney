import { AccountWallet, AztecAddress, FieldsOf, TxReceipt } from "@aztec/aztec.js"
import { useState } from "react"
import { TokenService } from "src/backend"

// TODO:
// import acc token service
// and use calls from token service

export const useTokenAction = (tokenService: TokenService | undefined) => {
  const [sendTxHash, setSendTxHash] = useState<string | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  console.log("error: ", error)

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
    token: string,
    to: string,
    amount: string,
    pub: boolean,
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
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

      const sentTx = await tokenService.sendToken(
        AztecAddress.fromString(token),
        AztecAddress.fromString(to),
        amount,
        pub,
      )

      console.log("sendToken sentTx: ", sentTx)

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
    token: string,
    to: string,
    amount: string,
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
    if (!tokenService) return

    if (!validateAmount(amount)) {
      setError("Amount must be a positive integer.")
      return
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      setIsLoading(true)

      const sentTx = await tokenService.shieldToken(
        AztecAddress.fromString(token),
        AztecAddress.fromString(to),
        amount,
      )
      console.log("shield sentTx: ", sentTx)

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
    token: string,
    to: string,
    amount: string,
    sender?: AccountWallet,
  ): Promise<FieldsOf<TxReceipt> | undefined> => {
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
        AztecAddress.fromString(token),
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
