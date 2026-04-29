import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  EmailPaymentActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
  Network,
} from "@obsidion/sdk"
import type { PaylinkInitParams } from "@obsidion/sdk"
import { AccountStorage, TransactionService, globalEventEmitter, NetworkStorage } from "src/core"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  usePaylinkRegistryContext,
} from "src/contexts"
import { Asset, EmailPaymentTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

export interface EmailPaymentResult {
  success: boolean
  error?: string
  txHash?: string
  paymentLink?: string
  queueId?: string
  paylinkParams?: PaylinkParams
}

export interface EmailClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export interface EmailRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export const usePaylinkEmail = () => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { registryUrl, emailRegistryAddress, paylinkStorageUrl } = usePaylinkRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const transactionService = TransactionService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount || !emailRegistryAddress) return

      try {
        const service = new PaylinkService(
          obsidionWallet,
          obsidionAccount,
          tokenService,
          ContractService.getInstance(),
          emailRegistryAddress,
          paylinkStorageUrl,
        )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        console.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, emailRegistryAddress])

  // Helper to mark a transaction as claimed
  const markTransactionAsClaimed = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        const currentAccount = await AccountStorage.get().getAccount()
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
          await AccountStorage.get().updateAccount(currentAccount)
          globalEventEmitter.emitAccountUpdated()
          return true
        }
        return false
      } catch (error) {
        console.error("[usePaylinkEmail] Error marking transaction as claimed:", error)
        return false
      }
    },
    [],
  )

  // Helper to mark a transaction as refunded
  const markTransactionAsRefunded = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        const currentAccount = await AccountStorage.get().getAccount()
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
          await AccountStorage.get().updateAccount(currentAccount)
          return true
        }
        return false
      } catch (error) {
        console.error("[usePaylinkEmail] Error marking transaction as refunded:", error)
        return false
      }
    },
    [],
  )

  /**
   * Create an email-protected paylink.
   * Computes email hash, deploys escrow contract, generates encrypted payment link.
   */
  const createEmailPaylink = useCallback(
    async (
      amount: string,
      expirationDays: number,
      email: string,
      selectedAsset: Asset,
    ): Promise<EmailPaymentResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount || !emailRegistryAddress) {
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

        // Compute email commitment hash
        const emailHash = await paylinkService.computeCommitmentHash(
          DEFAULT_CONTRACTS.paylinkEmail,
          email,
        )

        // Compute timestamps
        const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
        const fromClaimable = nowSeconds
        const untilClaimable = nowSeconds + BigInt(expirationDays * 86400)

        // Parse amount to bigint with decimals
        const amountBigInt = BigInt(Math.round(parseFloat(amount) * 10 ** selectedAsset.decimals))

        const initParams: PaylinkInitParams = {
          amount: amountBigInt,
          hash: emailHash,
          token: AztecAddress.fromString(selectedAsset.address),
          from_claimable: fromClaimable,
          until_claimable: untilClaimable,
          registry_address: emailRegistryAddress,
        }

        // Create the paylink contract (deploys escrow, proves tx, sends)
        const paylinkParams = await paylinkService.createPaylinkContract(
          initParams,
          DEFAULT_CONTRACTS.paylinkEmail,
        )

        const txHash = paylinkParams.txHash

        // Generate encrypted payment link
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
          recipient: email,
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
        console.error("Failed to create email paylink:", error)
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
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      emailRegistryAddress,
      transactionService,
      currentQueueId,
    ],
  )

  /**
   * Claim a paylink using a JWT proof (Google or Apple).
   */
  const claimPayment = useCallback(
    async (
      paylinkParams: PaylinkParams,
      jwt: string,
      provider: "google" | "apple",
      nonce_preimage: bigint,
      authorizationCode?: string,
    ): Promise<EmailClaimResult> => {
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

        // Build the proof input based on provider
        const proof =
          provider === "apple"
            ? { jwt, provider, authorizationCode: authorizationCode!, nonce_preimage }
            : { jwt, provider, nonce_preimage }

        const result = await paylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          proof,
        )

        const txHash = (await result.txHash).toString()
        transactionService.recordTransaction(claimQueueId, txHash, EmailPaymentActionEnum.CLAIM)

        const txResult = await result.txPromise
        transactionService.completeTransaction(claimQueueId, QueueStatus.SUCCESS, txResult.txHash)

        // Mark original transaction as claimed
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
        console.error("Failed to claim payment:", error)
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
   * Claim a paylink using a pre-generated zkJWT proof (cached or fresh).
   */
  const claimZkPayment = useCallback(
    async (
      paylinkParams: PaylinkParams,
      zkProof: { vkey: string[]; proof: string[]; public_inputs: string[] },
    ): Promise<EmailClaimResult> => {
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
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          { zkProof },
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
        console.error("Failed to claim payment (ZK):", error)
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
   * Refund a paylink (either pre-claim grace period or post-claim window expiry).
   */
  const refundPayment = useCallback(
    async (paylinkParams: PaylinkParams, gracePeriod: boolean): Promise<EmailRefundResult> => {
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

        const result = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.ciphertext,
          Fr.fromString(paylinkParams.txHash) as unknown as any, // TxHash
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

        // Mark the transaction as refunded in storage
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
        console.error("Failed to refund payment:", error)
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
   * Generate a payment link from existing paylink params.
   */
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

  /**
   * Send a paylink notification email to the recipient.
   */
  const sendPaylinkEmail = useCallback(
    async (email: string, paylink: string, txHash: string, networkId: string): Promise<boolean> => {
      const network = (await NetworkStorage.get().getNetwork()).type
      if (network === Network.SANDBOX) {
        console.log("Skipping paylink email in sandbox")
        return false
      }

      // TODO: mailgun is not supported for alpha
      // try {
      //   const response = await fetch(`${registryUrl}/api/mailgun/send-paylink`, {
      //     method: "POST",
      //     headers: {
      //       "Content-Type": "application/json",
      //     },
      //     body: JSON.stringify({ email, paylink, txHash, networkId }),
      //   })

      //   if (!response.ok) {
      //     const errorText = await response.text()
      //     console.error("Error response:", errorText)
      //     throw new Error(`Failed to send email: ${response.status} - ${errorText}`)
      //   }
      return true
      // } catch (error) {
      //   console.error("Failed to send paylink email:", error)
      //   return false
      // }
    },
    [registryUrl],
  )

  return {
    paylinkService,
    isProcessing,
    currentQueueId,
    createEmailPaylink,
    claimPayment,
    claimZkPayment,
    refundPayment,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
    sendPaylinkEmail,
  }
}
