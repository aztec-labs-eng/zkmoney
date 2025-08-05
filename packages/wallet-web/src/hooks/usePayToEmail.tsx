import { useState, useEffect } from "react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import {
  PayToEmailService,
  JwtInput,
  PayToEmailClaimTransactionResult,
  PayToEmailRefundTransactionResult,
  TokenService,
  getPaymentOptions,
  QueueStatus,
  TransactionProgress,
  Visibility,
} from "@obsidion/sdk"
import { Asset, EmailPaymentTransaction } from "src/types"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService, AccountStorage } from "src/backend"
import { AztecAddress } from "@aztec/aztec.js"
import { useEmail } from "./useEmail"
import { getEmailRegistryURL } from "src/utils"
export interface EmailPaymentResult {
  success: boolean
  error?: string
  txHash?: string
  escrowSecret?: string
  senderAddress?: string
  partialAddress?: string
  tokenAddress?: string
  paymentLink?: string
  queueId?: string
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

export interface PaymentData {
  email: string
  amount: string
  sourceType: Visibility
  destinationType: Visibility
  recipient: { label: string; value: string }
}

export interface EscrowData {
  escrowSecret: string | null
  obsidionAccountAddress: string | null
  partialAddress: string
  tokenAddress: string | null
  generatedPaylink: string | null
}

export const usePayToEmail = (wait?: boolean) => {
  const { obsidionAccount } = useAccountContext()
  const { pxe, aztecNode } = useNetworkContext()
  const [payToEmailService, setPayToEmailService] = useState<PayToEmailService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)
  const { autoAddEmailRecipient } = useEmail()

  useEffect(() => {
    const initPayToEmailService = async () => {
      if (!pxe || !obsidionAccount || wait || !aztecNode) return

      try {
        // Initialize the PayToEmailService with the user's wallet
        const tokenTransactionService = await TokenService.create(pxe, aztecNode, obsidionAccount)
        const service = new PayToEmailService(
          obsidionAccount,
          aztecNode,
          pxe,
          tokenTransactionService,
        )

        // Set a small delay to ensure any internal setup is complete
        // This helps prevent issues with PXE contract registration
        await new Promise((resolve) => setTimeout(resolve, 100))

        setPayToEmailService(service)
      } catch (error) {
        console.error("Error initializing pay-to-email service", error)
      }
    }

    initPayToEmailService()
  }, [pxe, obsidionAccount, wait, aztecNode])

  // Helper to mark a transaction as claimed
  const markTransactionAsClaimed = (
    escrowSecret: string,
    obsidionAccountAddress: string,
  ): boolean => {
    try {
      console.log("[usePayToEmail] Marking transaction as claimed")
      const currentAccount = AccountStorage.getCurrentAccount()
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
        const originalTxIndex = currentAccount.transactions.findIndex(
          (tx) =>
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === "Pay To Email" &&
            "escrowSecret" in tx &&
            tx.escrowSecret === escrowSecret &&
            "obsidionAccountAddress" in tx &&
            tx.obsidionAccountAddress === obsidionAccountAddress,
        )

        if (originalTxIndex >= 0) {
          console.log("[usePayToEmail] Found original Pay To Email transaction, marking as claimed")
          // Cast to EmailPaymentTransaction to access email-specific properties
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isClaimed = true
          // Clear the paylink since it's no longer valid
          emailTx.paylink = undefined
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          console.log("[usePayToEmail] Original transaction marked as claimed")

          // Trigger the accountUpdated event to refresh UI
          const event = new Event("accountUpdated")
          window.dispatchEvent(event)

          return true
        } else {
          console.log("[usePayToEmail] Could not find original transaction to mark as claimed")
          return false
        }
      }
      return false
    } catch (error) {
      console.error("[usePayToEmail] Error marking transaction as claimed:", error)
      return false
    }
  }

  // Helper to mark a transaction as refunded
  const markTransactionAsRefunded = (
    escrowSecret: string,
    obsidionAccountAddress: string,
  ): boolean => {
    try {
      const currentAccount = AccountStorage.getCurrentAccount()
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
        const originalTxIndex = currentAccount.transactions.findIndex(
          (tx) =>
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === "Pay To Email" &&
            "escrowSecret" in tx &&
            tx.escrowSecret === escrowSecret &&
            "obsidionAccountAddress" in tx &&
            tx.obsidionAccountAddress === obsidionAccountAddress,
        )

        if (originalTxIndex >= 0) {
          console.log(
            "[usePayToEmail] Found original Pay To Email transaction, marking as refunded",
          )
          // Cast to EmailPaymentTransaction to access email-specific properties
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isRefunded = true
          // Clear the paylink since it's no longer valid
          emailTx.paylink = undefined
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          console.log("[usePayToEmail] Original transaction marked as refunded")
          return true
        }
      }
      return false
    } catch (markError) {
      console.error(
        "[usePayToEmail] Error while marking original transaction as refunded:",
        markError,
      )
      return false
    }
  }

  // Function to send payment to an email address
  const sendPaymentToEmail = async (
    email: string,
    amount: string,
    selectedAsset: Asset,
    isRegistered: boolean,
    registeredAddress?: string,
  ): Promise<EmailPaymentResult> => {
    if (!payToEmailService || !pxe || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    // Get transaction queue service outside try block so it's available in catch
    const queueService = TransactionQueueService.getInstance()

    try {
      // Create transaction queue item - estimated 30s for full process
      const newQueueId = queueService.addToQueue(
        `Send ${amount} ${selectedAsset.symbol} to ${email}`,
        240000,
      )
      setCurrentQueueId(newQueueId)

      // Get payment options
      const paymentOptions = await getPaymentOptions(false)

      // Create transaction record early so it shows up even if it fails
      if (isRegistered && registeredAddress) {
        // For direct transfers, create a regular token transaction
        TransactionService.addTokenTransaction(
          "send",
          {
            symbol: selectedAsset.symbol,
            name: selectedAsset.name,
            address: selectedAsset.address,
            logo: selectedAsset.logo,
            amount: parseFloat(amount),
            decimals: selectedAsset.decimals,
            price: selectedAsset.price || 0,
          },
          "pending",
          "", // Will be updated with actual txHash
          registeredAddress, // recipient
          newQueueId, // queueId - so we can find and update this transaction later
        )
      } else {
        // For escrow transactions, create an email payment transaction
        TransactionService.createEmailPaymentTransaction(
          newQueueId,
          "", // Will be updated with actual txHash
          "Pay To Email",
          {
            symbol: selectedAsset.symbol,
            name: selectedAsset.name,
            address: selectedAsset.address,
            logo: selectedAsset.logo,
            amount: parseFloat(amount),
            decimals: selectedAsset.decimals,
            price: selectedAsset.price || 0,
          },
          email,
          "", // Will be updated with actual escrow secret
          "", // Will be updated with actual sender address
          "", // Will be updated with actual partial address
          "", // Will be updated with actual token address
          "", // Will be updated with actual paylink
        )
      }

      // Check if email is registered and we should send directly
      if (isRegistered && registeredAddress) {
        // Direct transfer to the registered address using the service
        const result = await payToEmailService.sendDirectToAddress(
          registeredAddress,
          amount,
          selectedAsset,
          email,
          paymentOptions,
        )

        // Get transaction hash and update the existing transaction record
        const txHash = await result.txHash
        const currentAccount = AccountStorage.getCurrentAccount()
        if (currentAccount) {
          const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === newQueueId)
          if (txIndex >= 0) {
            currentAccount.transactions[txIndex].txHash = txHash.toString()
            currentAccount.transactions[txIndex].status = QueueStatus.SUCCESS
            AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          }
        }
        //auto add the email to the address book
        autoAddEmailRecipient(email, registeredAddress)

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, QueueStatus.SUCCESS, Date.now())

        return {
          success: true,
          txHash: txHash.toString(),
          queueId: newQueueId,
        }
      } else {
        // Use the escrow process for unregistered emails via the service
        const result = await payToEmailService.createPayToEmail(
          email,
          amount,
          selectedAsset,
          paymentOptions,
        )

        // Get the initial result data
        const {
          escrowSecret,
          senderAddress,
          partialAddress,
          email: resultEmail,
          tokenAddress: resultTokenAddress,
        } = result
        const txHash = (await result.txHash).toString()

        // Generate and store the payment link
        const paylink = payToEmailService.generatePaymentLink(
          escrowSecret,
          senderAddress,
          partialAddress,
          resultTokenAddress,
        )

        // Update the existing transaction record with the actual values
        const currentAccount = AccountStorage.getCurrentAccount()
        if (currentAccount) {
          const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === newQueueId)
          if (txIndex >= 0) {
            const emailTx = currentAccount.transactions[txIndex] as EmailPaymentTransaction
            emailTx.txHash = txHash
            emailTx.escrowSecret = escrowSecret
            emailTx.obsidionAccountAddress = senderAddress
            emailTx.partialAddress = partialAddress
            emailTx.tokenAddress = resultTokenAddress
            emailTx.paylink = paylink
            AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          }
        }

        // mark as being mined
        queueService.updateStatus(
          newQueueId,
          QueueStatus.MINING,
          TransactionProgress.MINING,
          undefined,
          txHash,
        )

        // Wait for the transaction to complete
        await result.txPromise

        // Update status to completed
        queueService.updateStatus(
          newQueueId,
          QueueStatus.SUCCESS,
          TransactionProgress.SUCCESS,
          undefined,
          txHash,
        )

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, QueueStatus.SUCCESS, Date.now())

        return {
          success: true,
          txHash,
          escrowSecret,
          senderAddress,
          partialAddress,
          tokenAddress: resultTokenAddress,
          paymentLink: paylink,
          queueId: newQueueId,
        }
      }
    } catch (error) {
      console.error("Failed to send payment:", error)
      if (currentQueueId) {
        // Update the existing transaction record to failed status
        const currentAccount = AccountStorage.getCurrentAccount()
        if (currentAccount) {
          const txIndex = currentAccount.transactions.findIndex(
            (tx) => tx.queueId === currentQueueId,
          )
          if (txIndex >= 0) {
            currentAccount.transactions[txIndex].status = QueueStatus.FAILED
            currentAccount.transactions[txIndex].error =
              error instanceof Error ? error.message : "Unknown error"
            AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          }
        }

        queueService.updateStatus(
          currentQueueId,
          QueueStatus.FAILED,
          TransactionProgress.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
        TransactionService.updateTransactionCompletion(
          currentQueueId,
          QueueStatus.FAILED,
          Date.now(),
        )
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error occurred",
      }
    } finally {
      setIsProcessing(false)
    }
  }

  // Function to claim a payment
  const claimPayment = async (
    escrowSecret: string,
    senderAddress: string,
    partialAddress: string,
    tokenAddress: string,
    jwt: JwtInput,
    emailRegistryAddress: AztecAddress,
  ): Promise<EmailClaimResult> => {
    if (!payToEmailService || !pxe || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()

      // Create claim transaction queue item
      const claimQueueId = queueService.addToQueue(`Claim Payment using paylink`, 300000)
      setCurrentQueueId(claimQueueId)

      // Get fee payment options
      const paymentOptions = await getPaymentOptions(false)

      // Call the claim method via service
      const result: PayToEmailClaimTransactionResult = await payToEmailService.claimPayment(
        escrowSecret,
        senderAddress,
        partialAddress,
        tokenAddress,
        jwt,
        emailRegistryAddress,
        obsidionAccount,
        paymentOptions,
      )
      const txHash = (await result.txHash).toString()

      // Record transaction in history with minimal token information
      TransactionService.createEmailPaymentTransaction(
        claimQueueId,
        txHash,
        "Claim With Email",
        null,
        "",
      )

      // mark as being mined
      queueService.updateStatus(
        claimQueueId,
        QueueStatus.MINING,
        TransactionProgress.MINING,
        undefined,
        txHash,
      )

      const txResult = await result.txPromise

      // Update status to completed
      queueService.updateStatus(
        claimQueueId,
        QueueStatus.SUCCESS,
        TransactionProgress.SUCCESS,
        undefined,
        txResult.txHash,
      )

      // Update transaction with completion information
      TransactionService.updateTransactionCompletion(claimQueueId, "success", Date.now())

      // Mark the original transaction as claimed if possible
      if (senderAddress && escrowSecret) {
        markTransactionAsClaimed(escrowSecret, senderAddress)
      }

      return {
        success: true,
        txHash: txResult.txHash,
        queueId: claimQueueId,
      }
    } catch (error) {
      console.error("Failed to claim payment:", error)

      // Get transaction queue service to update status
      const queueService = TransactionQueueService.getInstance()
      if (currentQueueId) {
        queueService.updateStatus(
          currentQueueId,
          QueueStatus.FAILED,
          TransactionProgress.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
        TransactionService.updateTransactionCompletion(currentQueueId, "failed", Date.now())
      }

      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error occurred",
      }
    } finally {
      setIsProcessing(false)
    }
  }

  // Function to refund a payment
  //TODO: find the type for tokenInfo
  const refundPayment = async (
    escrowSecret: string,
    partialAddress: string,
    emailHash: string,
    tokenInfo?: any,
  ): Promise<EmailRefundResult> => {
    if (!payToEmailService || !pxe || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()

      // Create refund transaction queue item
      const refundQueueId = queueService.addToQueue("Refund Email Payment", 180000)
      setCurrentQueueId(refundQueueId)

      // Get payment options
      const paymentOptions = await getPaymentOptions(false)

      // Call refund method via the PayToEmailService
      const result: PayToEmailRefundTransactionResult = await payToEmailService.refundPayment(
        escrowSecret,
        partialAddress,
        emailHash,
        obsidionAccount,
        paymentOptions,
      )
      const txHash = (await result.txHash).toString()

      // Create transaction record
      TransactionService.createEmailPaymentTransaction(
        refundQueueId,
        txHash,
        "Claim Back",
        tokenInfo, // Include token info if available
        undefined, // No recipient for refund (sent back to sender)
        escrowSecret,
        obsidionAccount.getAddress().toString(),
        partialAddress,
        undefined,
      )
      //mark as being mined
      queueService.updateStatus(
        refundQueueId,
        QueueStatus.MINING,
        TransactionProgress.MINING,
        undefined,
        txHash,
      )

      await result.txPromise

      // Update status to completed
      queueService.updateStatus(
        refundQueueId,
        QueueStatus.SUCCESS,
        TransactionProgress.SUCCESS,
        undefined,
        txHash,
      )
      TransactionService.updateTransactionCompletion(refundQueueId, QueueStatus.SUCCESS, Date.now())

      // Mark the transaction as refunded in storage
      const obsidionAccountAddress = obsidionAccount.getAddress().toString()
      if (escrowSecret && obsidionAccountAddress) {
        markTransactionAsRefunded(escrowSecret, obsidionAccountAddress)
      }

      return {
        success: true,
        txHash,
        queueId: refundQueueId,
      }
    } catch (error) {
      console.error("Failed to refund payment:", error)

      // Get transaction queue service to update status
      const queueService = TransactionQueueService.getInstance()
      if (currentQueueId) {
        queueService.updateStatus(
          currentQueueId,
          QueueStatus.FAILED,
          100,
          error instanceof Error ? error.message : "Unknown error",
        )
        TransactionService.updateTransactionCompletion(
          currentQueueId,
          QueueStatus.FAILED,
          Date.now(),
        )
      }

      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error occurred",
      }
    } finally {
      setIsProcessing(false)
    }
  }

  const sendPaylinkEmail = async (
    email: string,
    paylink: string,
    txHash: string,
    networkId: string,
  ): Promise<boolean> => {
    const emailRegistryURL = getEmailRegistryURL()
    console.log("Sending paylink email to:", emailRegistryURL)
    console.log("Paylink:", paylink)
    console.log("TxHash:", txHash)
    console.log("Email:", email)

    try {
      const response = await fetch(`${emailRegistryURL}/api/mailgun/send-paylink`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, paylink, txHash, networkId }),
      })

      console.log("Response status:", response.status)
      console.log("Response headers:", response.headers)

      if (!response.ok) {
        const errorText = await response.text()
        console.error("Error response:", errorText)
        throw new Error(`Failed to send email: ${response.status} - ${errorText}`)
      }
      return true
    } catch (error) {
      console.error("Failed to send paylink email:", error)
      return false
    }
  }

  // Function to generate a payment link
  const generatePaymentLink = (
    escrowSecret: string,
    senderAddress: string,
    partialAddress: string,
    tokenAddress: string,
  ): string => {
    if (!payToEmailService) {
      console.error("Payment service not initialized")
      return ""
    }

    return payToEmailService.generatePaymentLink(
      escrowSecret,
      senderAddress,
      partialAddress,
      tokenAddress,
    )
  }

  return {
    payToEmailService,
    isProcessing,
    currentQueueId,
    sendPaymentToEmail,
    claimPayment,
    refundPayment,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
    sendPaylinkEmail,
  }
}
