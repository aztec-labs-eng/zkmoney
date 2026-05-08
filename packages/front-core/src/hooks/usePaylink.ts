import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import type { PaylinkInitParams, ClaimInput, ContractName } from "@obsidion/sdk"
import { nextOperationId } from "@obsidion/sdk"
import { TransactionService, TransactionStorage } from "src/core"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  usePaylinkRegistryContext,
} from "src/contexts"
import { Asset, PaylinkTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

export interface PaylinkResult {
  success: boolean
  error?: string
  txHash?: string
  paymentLink?: string
  queueId?: string
  paylinkParams?: PaylinkParams
}

export interface PaylinkClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export interface PaylinkRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

/**
 * Generalized paylink hook — supports both direct and email paylink types.
 * For direct paylinks, no identity verification or registry is needed.
 */
export const usePaylink = () => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const paylinkRegistry = usePaylinkRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const transactionService = TransactionService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount) return

      try {
        const service = new PaylinkService(
          obsidionWallet,
          obsidionAccount,
          tokenService,
          ContractService.getInstance(),
          paylinkRegistry.emailRegistryAddress ?? undefined,
          paylinkRegistry.paylinkStorageUrl,
        )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        console.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, paylinkRegistry.emailRegistryAddress])

  const matchesEmailPayment = (
    payToEmailSecret: string,
    obsidionAccountAddress: string,
  ) => (tx: any) =>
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
        console.error("[usePaylink] Error marking transaction as claimed:", error)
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
        console.error("[usePaylink] Error marking transaction as refunded:", error)
        return false
      }
    },
    [],
  )

  /**
   * Create a direct paylink (no identity verification).
   */
  const createDirectPaylink = useCallback(
    async (
      amount: string,
      expirationDays: number,
      selectedAsset: Asset,
    ): Promise<PaylinkResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)

      // Codex round-3 MUST-FIX: hoist `newQueueId` outside the try so the
      // catch block can use the just-minted local id, not the stale React
      // `currentQueueId` (setCurrentQueueId is async; `currentQueueId`
      // reflects the previous render). Without this, a pre-submit/prove
      // failure on the first paylink attempt leaves no queueId visible in
      // the catch and the synth row sticks PENDING forever.
      let newQueueId: string | undefined
      try {
        newQueueId = await transactionService.startTrackingTx(
          PaylinkActionEnum.PAY,
          240000,
          paylinkService,
        )
        setCurrentQueueId(newQueueId)

        const hash = await paylinkService.computeCommitmentHash(
          DEFAULT_CONTRACTS.paylinkDirect,
          "",
        )

        const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
        const fromClaimable = nowSeconds
        const untilClaimable = nowSeconds + BigInt(expirationDays * 86400)
        const amountBigInt = BigInt(Math.round(parseFloat(amount) * 10 ** selectedAsset.decimals))

        const initParams: PaylinkInitParams = {
          amount: amountBigInt,
          hash,
          token: AztecAddress.fromString(selectedAsset.address),
          from_claimable: fromClaimable,
          until_claimable: untilClaimable,
        }

        const usedToken = {
          symbol: selectedAsset.symbol,
          name: selectedAsset.name,
          address: selectedAsset.address,
          logo: selectedAsset.logo,
          amount: parseFloat(amount),
          decimals: selectedAsset.decimals,
          price: selectedAsset.price || 0,
          hasUnknownAmount: false,
        }

        // U4: mint operationId BEFORE the wallet dispatch so proving-progress
        // events emit with this correlator and the cancel router can route
        // an `cancelled-local` emit to this synth row's queueId.
        const operationId = nextOperationId("paylink-create")
        await transactionService.recordPreSubmitPaylinkRow(newQueueId, operationId, {
          action: PaylinkActionEnum.PAY,
          flavor: "direct",
          token: { ...usedToken },
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: selectedAsset.address,
        })

        const paylinkParams = await paylinkService.createPaylinkContract(
          initParams,
          DEFAULT_CONTRACTS.paylinkDirect,
          { operationId },
        )

        const txHash = paylinkParams.txHash

        // Codex round-2 SHOULD-FIX: patch txHash + secret + partialAddress
        // BEFORE generatePaymentLink. If link generation/storage throws
        // (backend rejects), the row already has the real on-chain hash, so
        // the polling loop's later writeTerminalToTransactionStorage can
        // match by hash and reconcile to SUCCESS once the tx mines. The URL
        // patch is a follow-up after generation succeeds.
        await transactionService.patchTxHashForQueue(newQueueId, txHash)
        await transactionService.patchPaylinkSynthRow(newQueueId, {
          payToEmailSecret: paylinkParams.secret.toString(),
          partialAddress: paylinkParams.initHash.toString(),
        })

        const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
        await transactionService.patchPaylinkSynthRow(newQueueId, {
          paylink: paymentLink,
        })
        // Codex round-1 MUST-FIX: do NOT eagerly mark the row SUCCESS here.
        // `wallet.sendTx({ wait: NO_WAIT })` returns post-submit but
        // pre-mining (`ObsidionWallet.ts:911-912`); writing SUCCESS now
        // would clear `queueId` and flip `canShowCancel = false`, blocking
        // the post-submit on-chain cancel race for the entire mempool
        // window. The terminal SUCCESS write is owned by
        // `TxLifecycleService`'s pending-resolved listener, driven by the
        // polling loop's `node.getTxReceipt` probe of the pending record
        // the wallet wrote. The activity row stays MINING until that lands.

        return {
          success: true,
          txHash,
          paymentLink,
          queueId: newQueueId,
          paylinkParams,
        }
      } catch (error) {
        console.error("Failed to create direct paylink:", error)
        if (newQueueId !== undefined) {
          transactionService.completeTransaction(
            newQueueId,
            QueueStatus.FAILED,
            undefined,
            error instanceof Error ? error.message : "Unknown error",
          )
        }
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        setIsProcessing(false)
      }
    },
    [paylinkService, obsidionWallet, obsidionAccount, transactionService],
  )

  /**
   * Claim a direct paylink (no proof needed).
   */
  const claimDirectPaylink = useCallback(
    async (paylinkParams: PaylinkParams): Promise<PaylinkClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)

      try {
        const claimQueueId = await transactionService.startTrackingTx(
          PaylinkActionEnum.CLAIM,
          300000,
          paylinkService,
        )
        setCurrentQueueId(claimQueueId)

        const result = await paylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkDirect,
          paylinkParams,
          {} as ClaimInput,
        )

        const txHash = (await result.txHash).toString()
        transactionService.recordTransaction(claimQueueId, txHash, PaylinkActionEnum.CLAIM, {
          flavor: "direct",
        })

        const txResult = await result.txPromise
        transactionService.completeTransaction(claimQueueId, QueueStatus.SUCCESS, txResult.txHash)

        if (paylinkParams.secret) {
          markTransactionAsClaimed(
            paylinkParams.secret.toString(),
            obsidionAccount.getAddress().toString(),
          )
        }

        return {
          success: true,
          txHash: txResult.txHash,
          queueId: claimQueueId,
        }
      } catch (error) {
        console.error("Failed to claim direct paylink:", error)
        if (currentQueueId) {
          transactionService.completeTransaction(
            currentQueueId,
            QueueStatus.FAILED,
            undefined,
            error instanceof Error ? error.message : "Unknown error",
          )
        }
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        setIsProcessing(false)
      }
    },
    [paylinkService, obsidionWallet, obsidionAccount, transactionService, currentQueueId],
  )

  /**
   * Refund a paylink (works for any type).
   */
  const refundPaylink = useCallback(
    async (
      paylinkParams: PaylinkParams,
      gracePeriod: boolean,
    ): Promise<PaylinkRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)

      try {
        const refundQueueId = await transactionService.startTrackingTx(
          PaylinkActionEnum.CLAIM_BACK,
          180000,
          paylinkService,
        )
        setCurrentQueueId(refundQueueId)

        const paylinkType = paylinkParams.paylinkType as ContractName
        const result = await paylinkService.refundPaylink(
          paylinkType,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.ciphertext,
          Fr.fromString(paylinkParams.txHash) as unknown as any,
          gracePeriod,
        )

        const txHash = (await result.txHash).toString()
        transactionService.recordTransaction(
          refundQueueId,
          txHash,
          PaylinkActionEnum.CLAIM_BACK,
          { flavor: "direct" },
        )

        await result.txPromise
        transactionService.completeTransaction(refundQueueId, QueueStatus.SUCCESS, txHash)

        markTransactionAsRefunded(
          paylinkParams.secret.toString(),
          obsidionAccount.getAddress().toString(),
        )

        return {
          success: true,
          txHash,
          queueId: refundQueueId,
        }
      } catch (error) {
        console.error("Failed to refund paylink:", error)
        if (currentQueueId) {
          transactionService.completeTransaction(
            currentQueueId,
            QueueStatus.FAILED,
            undefined,
            error instanceof Error ? error.message : "Unknown error",
          )
        }
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        setIsProcessing(false)
      }
    },
    [paylinkService, obsidionWallet, obsidionAccount, transactionService, currentQueueId],
  )

  const generatePaymentLink = useCallback(
    async (params: PaylinkParams): Promise<string> => {
      if (!paylinkService) {
        console.error("Payment service not initialized")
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
