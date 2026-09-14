import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useState, useEffect, useCallback } from "react"
import {
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
  Network,
  tokenDecimalsForNetwork,
} from "@obsidion/sdk"
import type { PaylinkInitParams, ClaimInput, ContractName } from "@obsidion/sdk"
import { claimRowAmount, patchClaimRowMemo, readPaylinkNote } from "./readPaylinkNote"
import { failedResult } from "./trackedOutcome"
import { selectWalletAsset } from "../utils/tokenIdentity"
import {
  TxLifecycleService,
  TransactionStorage,
  isRefundInFlight,
  markRefundInFlight,
  clearRefundInFlight,
  isPaylinkAlreadySpentRevert,
  PAYLINK_ALREADY_SPENT_MESSAGE,
  getPaylinkServiceFactory,
  paylinkWindows,
  runTrackedOperation,
} from "src/core"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useOidcKeyRegistryContext,
} from "src/contexts"
import { Asset, PaylinkTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { parseEscrowAmount } from "../utils/escrowAmount"
import { logger } from "src/utils/logger"

export interface PaylinkResult {
  success: boolean
  error?: string
  txHash?: string
  paymentLink?: string
  queueId?: string
  operationId?: string
  paylinkParams?: PaylinkParams
  /**
   * The tx reached the node but a later step failed (pending-record persist, a patch, link
   * generation). Callers MUST treat it as a non-retryable submitted state: re-tapping would
   * double-escrow. Distinct from `success: false` with a plain error (pre-submit).
   */
  submittedTrackingFailed?: boolean
}

export interface PaylinkClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
  operationId?: string
  submittedTrackingFailed?: boolean
}

export interface PaylinkRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
  operationId?: string
  submittedTrackingFailed?: boolean
}

/**
 * Generalized paylink hook — supports both direct and email paylink types.
 * For direct paylinks, no identity verification or registry is needed.
 */
export const usePaylink = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { tokenService, teeSigner, assets, activeTokenAddress } = useAssetContext()
  const paylinkRegistry = useOidcKeyRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const txLifecycleService = TxLifecycleService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount) return

      try {
        // Generation seam: a v4-canonical device constructs the v4-origin
        // PaylinkService (see setPaylinkServiceFactory).
        const factory = getPaylinkServiceFactory()
        const service = factory
          ? await factory({
              wallet: obsidionWallet,
              sender: obsidionAccount,
              tokenService,
              contractService: ContractService.getInstance(),
              registryAddress: paylinkRegistry.oidcKeyRegistryAddress ?? undefined,
            })
          : new PaylinkService(
              obsidionWallet,
              obsidionAccount,
              tokenService,
              ContractService.getInstance(),
              paylinkRegistry.oidcKeyRegistryAddress ?? undefined,
            )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        logger.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, paylinkRegistry.oidcKeyRegistryAddress])

  // Fan the TEE signer from `AssetContext` into the local `PaylinkService`.
  // `useAsset` owns the single connect call (background, off the asset-
  // bootstrap critical path) and exposes the result through `AssetContext`;
  // this effect mirrors `tokenService.setTeeSigner` for paylink.
  //
  // We call `setTeeSigner(teeSigner)` whenever either changes — including
  // when `teeSigner` transitions BACK to `undefined` after a config switch
  // (account / network / portal change in `useAsset`'s cleanup). The
  // `ServiceBase.setTeeSigner(undefined)` clear path is what guards
  // against a stale signer lingering on PaylinkService.
  useEffect(() => {
    if (!paylinkService) return
    paylinkService.setTeeSigner(teeSigner)
  }, [paylinkService, teeSigner])

  const matchesEmailPayment =
    (payToEmailSecret: string, obsidionAccountAddress: string) => (tx: any) =>
      "emailPaymentAction" in tx &&
      tx.emailPaymentAction === "Pay To Email" &&
      "payToEmailSecret" in tx &&
      tx.payToEmailSecret === payToEmailSecret &&
      "obsidionAccountAddress" in tx &&
      tx.obsidionAccountAddress === obsidionAccountAddress

  const markTransactionAsClaimed = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        return await TransactionStorage.get().updateTransaction(
          matchesEmailPayment(payToEmailSecret, obsidionAccountAddress),
          (tx) => {
            const emailTx = tx as PaylinkTransaction
            emailTx.isClaimed = true
            emailTx.paylink = undefined
          },
        )
      } catch (error) {
        logger.error("[usePaylink] Error marking transaction as claimed:", error)
        return false
      }
    },
    [],
  )

  const markTransactionAsRefunded = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        return await TransactionStorage.get().updateTransaction(
          matchesEmailPayment(payToEmailSecret, obsidionAccountAddress),
          (tx) => {
            const emailTx = tx as PaylinkTransaction
            emailTx.isRefunded = true
            emailTx.paylink = undefined
          },
        )
      } catch (error) {
        logger.error("[usePaylink] Error marking transaction as refunded:", error)
        return false
      }
    },
    [],
  )

  /** Create a direct paylink (no identity verification). */
  const createDirectPaylink = useCallback(
    async (
      amount: string,
      expirationDays: number,
      selectedAsset: Asset,
      opts?: {
        /** Parks the send after simulation until it resolves; reject to abort before signing. */
        confirmGate?: Promise<unknown>
        /** Free-text memo the claimer sees; rides the funding `Transfer.meta` and both activity rows. */
        memo?: string
        /** The creator's tag, for the claimer to verify against the funding transfer's sender. */
        senderTag?: string
      },
      /** Explicit claim-window length in seconds; positive finite wins over `expirationDays`. */
      expirySecondsOverride?: number,
    ): Promise<PaylinkResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        console.error("[usePaylink] createDirectPaylink: payment service not initialized", {
          paylinkService: !!paylinkService,
          obsidionWallet: !!obsidionWallet,
          obsidionAccount: !!obsidionAccount,
          tokenService: !!tokenService,
          oidcKeyRegistryAddress: paylinkRegistry.oidcKeyRegistryAddress ?? null,
        })
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      try {
        const hash = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect, "")

        const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
        const useOverride =
          expirySecondsOverride !== undefined &&
          Number.isFinite(expirySecondsOverride) &&
          expirySecondsOverride > 0
        // No grace: claimable immediately; the refund window makes cancel-before-claim unnecessary.
        const windows = paylinkWindows(
          nowSeconds,
          BigInt(useOverride ? expirySecondsOverride : expirationDays * 86400),
          0n,
        )
        const { atomic: amountBigInt, human: amountHuman } = parseEscrowAmount(
          amount,
          selectedAsset.decimals,
        )

        const initParams: PaylinkInitParams = {
          amount: amountBigInt,
          hash,
          token: AztecAddress.fromStringUnsafe(selectedAsset.address),
          window: windows,
          // Binds the paylink's secrets to the creator, so every escrow is recoverable from the
          // passkey alone. Undefined falls back to random secrets that live only on the local row.
          masterSecret: await getSecretKey(),
          memo: opts?.memo,
          senderTag: opts?.senderTag,
        }

        const usedToken = {
          symbol: selectedAsset.symbol,
          name: selectedAsset.name,
          address: selectedAsset.address,
          logo: selectedAsset.logo,
          amount: amountHuman,
          decimals: selectedAsset.decimals,
          price: selectedAsset.price || 0,
          hasUnknownAmount: false,
        }

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-create",
            row: {
              action: PaylinkActionEnum.PAY,
              flavor: "direct",
              token: { ...usedToken },
              obsidionAccountAddress: obsidionAccount.getAddress().toString(),
              tokenAddress: selectedAsset.address,
              memo: opts?.memo,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            // Paylink deposit nullifies sender notes via the inner `transfer`; required by
            // `prepareDepositSubmit`.
            const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()
            const paylinkParams = await paylinkService.createPaylinkContract(
              initParams,
              DEFAULT_CONTRACTS.paylinkDirect,
              {
                operationId,
                ...(opts?.confirmGate !== undefined ? { confirmGate: opts.confirmGate } : {}),
                resolveSpendMetadata,
              },
            )
            const txHash = paylinkParams.txHash
            // The secret and windows land before the link is generated, so the row is recoverable
            // even if the link backend rejects.
            await txLifecycleService.patchPaylinkSynthRow(queueId, {
              payToEmailSecret: paylinkParams.secret.toString(),
              fallbackSecret: paylinkParams.fallbackSecret.toString(),
              fromClaimable: Number(windows.fromClaimable),
              untilClaimable: Number(windows.untilClaimable),
              refundableUntil: Number(windows.refundableUntil),
            })
            const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
            await txLifecycleService.patchPaylinkSynthRow(queueId, { paylink: paymentLink })
            return { txHash, paymentLink, paylinkParams }
          },
        )
        // The row stays MINING until the receipt poller sees the deploy tx mine.
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to create direct paylink:", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.value.txHash,
          paymentLink: outcome.value.paymentLink,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
          paylinkParams: outcome.value.paylinkParams,
        }
      } catch (err) {
        logger.error("[usePaylink] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
      } finally {
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      tokenService,
      paylinkRegistry,
      txLifecycleService,
    ],
  )

  /**
   * Claim a direct paylink (no proof needed). The pending row is written before
   * `paylinkService.claimPaylink` so its `reconstructPaylinkContract` (node RPCs + PXE
   * simulation) has a row to land FAILED on if it rejects.
   */
  const claimDirectPaylink = useCallback(
    async (paylinkParams: PaylinkParams): Promise<PaylinkClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      try {
        const note = await readPaylinkNote(paylinkService, paylinkParams)
        const walletAsset = selectWalletAsset(assets, activeTokenAddress)
        const decimals =
          walletAsset?.decimals ?? tokenDecimalsForNetwork(currentNetwork?.type ?? Network.SANDBOX)
        const usedToken = {
          symbol: walletAsset?.symbol ?? WALLET_TOKEN_SYMBOL,
          name: walletAsset?.name ?? WALLET_TOKEN_SYMBOL,
          address: walletAsset?.address ?? "",
          logo: walletAsset?.logo ?? "",
          ...claimRowAmount(note, decimals),
          decimals,
          price: walletAsset?.price ?? 0,
        }

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-claim",
            row: {
              action: PaylinkActionEnum.CLAIM,
              flavor: "direct",
              token: usedToken,
              obsidionAccountAddress: obsidionAccount.getAddress().toString(),
              tokenAddress: walletAsset?.address,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            // Claim only RECEIVES notes; no sender-side nullification happens here, so
            // `claimPaylink` takes no `resolveSpendMetadata` resolver.
            const result = await paylinkService.claimPaylink(
              DEFAULT_CONTRACTS.paylinkDirect,
              paylinkParams,
              {} as ClaimInput,
              { operationId, kind: "paylink-claim" },
            )
            const txHash = (await result.txHash).toString()
            patchClaimRowMemo(paylinkService, paylinkParams, queueId)
            await result.txPromise
            if (paylinkParams.secret) {
              markTransactionAsClaimed(
                paylinkParams.secret.toString(),
                obsidionAccount.getAddress().toString(),
              )
            }
            return { txHash }
          },
        )
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to claim direct paylink:", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.txHash,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
        }
      } catch (err) {
        logger.error("[usePaylink] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
      } finally {
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      txLifecycleService,
      assets,
      markTransactionAsClaimed,
    ],
  )

  /** Refund a paylink (works for any type). */
  const refundPaylink = useCallback(
    async (
      paylinkParams: PaylinkParams,
      opts?: {
        /** The creator's own memo, so the refund `Transfer` carries it back. */
        memo?: string
      },
    ): Promise<PaylinkRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)

      // Double-refund guard.
      const secretStr = paylinkParams.secret.toString()
      const accountStr = obsidionAccount.getAddress().toString()
      if (isRefundInFlight(secretStr)) {
        setIsProcessing(false)
        return { success: false, error: "A refund for this paylink is already in progress." }
      }

      // if no guard is set, set it
      markRefundInFlight(secretStr)
      let payRow: PaylinkTransaction | undefined
      try {
        const existing = await TransactionStorage.get().getTransactions()
        payRow = existing.find(matchesEmailPayment(secretStr, accountStr)) as
          | PaylinkTransaction
          | undefined
        if (payRow?.isRefunded) {
          // Clear the guard the early-return holds so a legitimately-refunded
          // row doesn't leave it stuck (matches the `finally` semantics).
          clearRefundInFlight(secretStr)
          setIsProcessing(false)
          return { success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE }
        }
      } catch (lookupErr) {
        logger.warn("[usePaylink] refund pre-flight row lookup failed:", lookupErr)
      }

      try {
        const walletAsset = selectWalletAsset(assets, activeTokenAddress)
        const decimals =
          walletAsset?.decimals ?? tokenDecimalsForNetwork(currentNetwork?.type ?? Network.SANDBOX)
        const usedToken = {
          symbol: walletAsset?.symbol ?? WALLET_TOKEN_SYMBOL,
          name: walletAsset?.name ?? WALLET_TOKEN_SYMBOL,
          address: walletAsset?.address ?? "",
          logo: walletAsset?.logo ?? "",
          // The link carries no amount; the create row does.
          amount: payRow?.token?.amount ?? 0,
          decimals,
          price: walletAsset?.price ?? 0,
          hasUnknownAmount: payRow?.token?.amount == null,
        }

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-refund",
            row: {
              action: PaylinkActionEnum.CLAIM_BACK,
              flavor: "direct",
              token: usedToken,
              obsidionAccountAddress: accountStr,
              tokenAddress: walletAsset?.address,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            try {
              const result = await paylinkService.refundPaylink(paylinkParams, {
                operationId,
                kind: "paylink-refund",
                memo: opts?.memo,
              })
              const txHash = (await result.txHash).toString()
              await result.txPromise
              await markTransactionAsRefunded(secretStr, accountStr)
              return { txHash }
            } catch (err) {
              // A refund of an already-claimed-or-refunded paylink reverts on the shared nullifier,
              // at dispatch or in the receipt.
              if (isPaylinkAlreadySpentRevert(err)) throw new Error(PAYLINK_ALREADY_SPENT_MESSAGE)
              throw err
            }
          },
        )
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to refund paylink:", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.value.txHash,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
        }
      } catch (err) {
        logger.error("[usePaylink] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
      } finally {
        clearRefundInFlight(secretStr)
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      txLifecycleService,
      assets,
      markTransactionAsRefunded,
    ],
  )

  const generatePaymentLink = useCallback(
    async (params: PaylinkParams): Promise<string> => {
      if (!paylinkService) {
        logger.error("Payment service not initialized")
        return ""
      }
      return paylinkService.generatePaymentLink(params)
    },
    [paylinkService],
  )

  return {
    paylinkService,
    isProcessing,
    currentQueueId,
    createDirectPaylink,
    claimDirectPaylink,
    refundPaylink,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
  }
}
