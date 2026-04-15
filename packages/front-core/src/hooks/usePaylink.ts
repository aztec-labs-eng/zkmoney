import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  EmailPaymentActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import type { PaylinkInitParams, ClaimInput, ContractName } from "@obsidion/sdk"
import {
  AccountStorage,
  TransactionService,
  globalEventEmitter,
} from "src/backend"
import { useAccountContext, useAssetContext, useAztecContext, useEmailContext } from "src/contexts"
import { Asset, EmailPaymentTransaction } from "src/types"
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
  const emailContext = useEmailContext()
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
          emailContext?.emailRegistryAddress ?? undefined,
          emailContext?.paylinkStorageUrl,
        )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        console.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, emailContext?.emailRegistryAddress])

  const markTransactionAsClaimed = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        const currentAccount = await AccountStorage.get().getCurrentAccount()
        if (!currentAccount) return false

        const originalTxIndex = currentAccount.transactions.findIndex(
          (tx) =>
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === "Pay To Email" &&
            "payToEmailSecret" in tx &&
            tx.payToEmailSecret === payToEmailSecret &&
            "obsidionAccountAddress" in tx &&
            tx.obsidionAccountAddress === obsidionAccountAddress,
        )

        if (originalTxIndex >= 0) {
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isClaimed = true
          emailTx.paylink = undefined
          await AccountStorage.get().updateAccount(currentAccount.completeAddress, currentAccount)
          globalEventEmitter.emitAccountUpdated()
          return true
        }
        return false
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
        const currentAccount = await AccountStorage.get().getCurrentAccount()
        if (!currentAccount) return false

        const originalTxIndex = currentAccount.transactions.findIndex(
          (tx) =>
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === "Pay To Email" &&
            "payToEmailSecret" in tx &&
            tx.payToEmailSecret === payToEmailSecret &&
            "obsidionAccountAddress" in tx &&
            tx.obsidionAccountAddress === obsidionAccountAddress,
        )

        if (originalTxIndex >= 0) {
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isRefunded = true
          emailTx.paylink = undefined
          await AccountStorage.get().updateAccount(currentAccount.completeAddress, currentAccount)
          return true
        }
        return false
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

      try {
        const newQueueId = await transactionService.startTrackingTx(
          EmailPaymentActionEnum.PAY,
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

        const paylinkParams = await paylinkService.createPaylinkContract(
          initParams,
          DEFAULT_CONTRACTS.paylinkDirect,
        )

        const txHash = paylinkParams.txHash
        const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)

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

        transactionService.recordTransaction(newQueueId, txHash, EmailPaymentActionEnum.PAY, {
          token: { ...usedToken },
          payToEmailSecret: paylinkParams.secret.toString(),
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          partialAddress: paylinkParams.initHash.toString(),
          tokenAddress: selectedAsset.address,
          paylink: paymentLink,
        })

        transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txHash)

        return {
          success: true,
          txHash,
          paymentLink,
          queueId: newQueueId,
          paylinkParams,
        }
      } catch (error) {
        console.error("Failed to create direct paylink:", error)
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
          EmailPaymentActionEnum.CLAIM,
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
        transactionService.recordTransaction(claimQueueId, txHash, EmailPaymentActionEnum.CLAIM)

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
          EmailPaymentActionEnum.CLAIM_BACK,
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
          EmailPaymentActionEnum.CLAIM_BACK,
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
