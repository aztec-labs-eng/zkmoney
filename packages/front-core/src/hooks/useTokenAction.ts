import { useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TokenService, TokenTransactionResult } from "@obsidion/sdk"
import { useAccountContext } from "src/contexts"
import { TokenStorage } from "src/core"
import type { Token } from "src/types"
import { validateAddress, validateAmount } from "src/utils"

export const useTokenAction = (tokenService: TokenService | null) => {
  const { obsidionAccount } = useAccountContext()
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

  /**
   * Send a token transfer. THROWS on failure:
   * - `tokenService` not available → throws Error.
   * - Invalid recipient or amount → throws Error.
   * - Service-side rejection (incl. AbortError, SubmittedPendingRecordPersistError) → rethrows.
   *
   * The hook still sets `error` state for any other consumers of the hook's
   * read surface, but the awaiting caller (`usePaymentFlow.handleConfirmSend`)
   * MUST handle the rejection. The previous shape of returning `undefined` on
   * failure swallowed typed errors (notably `SubmittedPendingRecordPersistError`
   * and `AbortError`), which broke the in-flow modal's failure-discriminator
   * and Cancel paths.
   */
  const sendToken = async (
    token: Token,
    to: string,
    amount: string,
    opts?: {
      operationId?: string
      /**
       * Optional cancellation predicate (immediate-cancel-dismiss plan,
       * 2026-05-12). Forwarded to `TokenService.sendToken`, which checks
       * it after consumer-side prep awaits but before the wallet's
       * `withProvingScope` opens. If the predicate returns true, the
       * service throws `makePaylinkPreDispatchAbortError`; the caller
       * (`usePaymentFlow.handleConfirmSend`) discriminates via
       * `isPaylinkPreDispatchAbortError` and owns the synth-row
       * terminalize.
       */
      isCancelled?: () => boolean
    },
  ): Promise<TokenTransactionResult> => {
    if (!tokenService) {
      const err = new Error("Token service not available")
      setError(err.message)
      throw err
    }

    if (!validateAddress(to)) {
      const err = new Error("Invalid recipient address.")
      setError(err.message)
      throw err
    }

    if (!validateAmount(amount)) {
      const err = new Error("Invalid amount.")
      setError(err.message)
      throw err
    }

    try {
      setError(undefined)
      setSendTxHash(undefined)
      setIsLoading(true)

      // forward the caller-supplied `operationId` so
      // `proving-progress` stage events fire under the right scope and the
      // synth-row bridge in `TxLifecycleService` can correlate them.
      // Round-6 (immediate-cancel-dismiss): also forward `isCancelled`.
      // ObsidionAccount nullifies sender notes inside `transfer_private_to_private`,
      // so `TokenService.sendToken` requires a `resolveSpendMetadata` resolver
      // for the TEE-signed spend-metadata path. Build it from the current
      // account's `makeSpendMetadataResolver()`.
      if (!obsidionAccount) {
        const err = new Error(
          "ObsidionAccount not available — required for spend-metadata resolution.",
        )
        setError(err.message)
        throw err
      }
      const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()

      const txHandle = await tokenService.sendToken(AztecAddress.fromStringUnsafe(to), amount, {
        ...(opts?.operationId !== undefined ? { operationId: opts.operationId } : {}),
        ...(opts?.isCancelled !== undefined ? { isCancelled: opts.isCancelled } : {}),
        resolveSpendMetadata,
      })

      setSendTxHash(txHandle.txHash.toString())
      return txHandle
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong")
      throw err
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
