import { useCallback, useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TokenService, TokenTransactionResult } from "@obsidion/sdk"
import { useAccountContext } from "src/contexts"
import { TokenStorage } from "src/core"
import type { Token } from "src/types"
import { validateAddress, validateAmount } from "src/utils"
import { logger } from "src/utils/logger"

export const useTokenAction = (tokenService: TokenService | null) => {
  const { obsidionAccount } = useAccountContext()
  const [sendTxHash, setSendTxHash] = useState<string | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const addToken = async (address: string) => {
    logger.log("Adding token...", address)
    if (!tokenService) {
      logger.error("Token Service not found")
      throw new Error("Token Service not available")
    }

    try {
      const tokenInfo = await tokenService.fetchTokenInformation()
      if (!tokenInfo) {
        logger.error("Token information not found")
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
      logger.error("Error adding token:", error)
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
  // Memoized: `usePaymentFlow` passes this into a lazy-start prepare effect via
  // `startSend`'s deps. An unstable identity (recreated every render) would make
  // that effect re-run and `teardownPrepare` self-abort the live confirm gate
  // before the user confirms. Stable across renders unless the service/account
  // changes.
  const sendToken = useCallback(async (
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
      /**
       * Lazy-start simulation gate (forwarded to `TokenService.sendToken` →
       * `wallet.sendTx`). When the caller (`usePaymentFlow`) starts the send
       * speculatively at confirmation-modal mount, the wallet runs sync + sim +
       * TEE finalize, then blocks on this promise before signing/prove/submit.
       * Resolve on confirm; reject (AbortError) on dismiss/TTL. Undefined =
       * eager (current) behavior.
       */
      confirmGate?: Promise<unknown>
      /**
       * Lazy-start: run the service leg `silent` so the speculative pre-confirm
       * phase does not emit PROVING/FAILED status into the activity row. The
       * post-confirm UI is driven by the wallet-boundary proving-progress + the
       * synth-row bridge instead. Undefined/false = current behavior.
       */
      silent?: boolean
      /** Payment request this send fulfills; carried in the on-chain `Transfer.meta`. */
      requestId?: string
      /** Sender's bare tag, carried in the meta for recipient-side attribution. */
      senderTag?: string
      /** Recipient's bare tag, carried in the meta for the sender's own history scan. */
      recipientTag?: string
      /** Free-text memo, carried in the meta. */
      memo?: string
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
      // Immediate-cancel-dismiss: also forward `isCancelled`.
      // ObsidionAccount nullifies sender notes inside `transfer`,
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
        // Lazy-start: forward the confirm gate + silent flag so the speculative
        // pre-confirm leg blocks signing/prove/submit and stays status-silent.
        ...(opts?.confirmGate !== undefined ? { confirmGate: opts.confirmGate } : {}),
        ...(opts?.silent !== undefined ? { silent: opts.silent } : {}),
        ...(opts?.requestId !== undefined ? { requestId: opts.requestId } : {}),
        ...(opts?.senderTag !== undefined ? { senderTag: opts.senderTag } : {}),
        ...(opts?.recipientTag !== undefined ? { recipientTag: opts.recipientTag } : {}),
        ...(opts?.memo !== undefined ? { memo: opts.memo } : {}),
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
  }, [tokenService, obsidionAccount])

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
