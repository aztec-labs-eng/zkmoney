import { useState, useEffect } from "react"
import {
  JwtInput,
  PayToEmailClaimTransactionResult,
  PayToEmailRefundTransactionResult,
  QueueStatus,
  Visibility,
  EmailPaymentActionEnum,
  PaylinkService,
  ContractService,
  PayToEmailService,
  PaylinkParams,
  PaylinkInitParams,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import {
  AccountStorage,
  NETWORK,
  NetworkStorage,
  TransactionService,
  globalEventEmitter,
} from "src/backend"
import { useAccountContext, useAssetContext, useAztecContext, useEmailContext } from "src/contexts"
import { Asset, EmailPaymentTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/aztec.js/tx"

export interface EmailPaymentResult {
  success: boolean
  error?: string
  txHash?: string
  payToEmailSecret?: string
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
  payToEmailSecret: string | null
  obsidionAccountAddress: string | null
  partialAddress: string
  tokenAddress: string | null
  generatedPaylink: string | null
}

export const usePayToEmail = () => {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { autoAddEmailRecipient, registryUrl, emailRegistryAddress } = useEmailContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [payToEmailService, setPayToEmailService] = useState<PayToEmailService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const transactionService = TransactionService.getInstance()

  useEffect(() => {
    const initPayToEmailService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount || !emailRegistryAddress) return

      try {
        // Initialize the PayToEmailService with the user's wallet
        const paylinkService = new PaylinkService(
          obsidionWallet,
          obsidionAccount,
          tokenService,
          ContractService.getInstance(),
          emailRegistryAddress,
        )

        // also need to create the paytoemail service
        const payToEmailService = new PayToEmailService(
          obsidionWallet,
          obsidionAccount,
          tokenService,
          emailRegistryAddress,
        )

        // Set a small delay to ensure any internal setup is complete
        // This helps prevent issues with PXE contract registration
        await new Promise((resolve) => setTimeout(resolve, 100))

        setPaylinkService(paylinkService)
        setPayToEmailService(payToEmailService)
      } catch (error) {
        console.error("Error initializing pay-to-email service", error)
      }
    }

    initPayToEmailService()
  }, [obsidionWallet, tokenService, obsidionAccount])

  // Helper to mark a transaction as claimed
  const markTransactionAsClaimed = async (
    payToEmailSecret: string,
    obsidionAccountAddress: string,
  ): Promise<boolean> => {
    try {
      console.log("[usePayToEmail] Marking transaction as claimed")
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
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
          console.log("[usePayToEmail] Found original Pay To Email transaction, marking as claimed")
          // Cast to EmailPaymentTransaction to access email-specific properties
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isClaimed = true
          // Clear the paylink since it's no longer valid
          emailTx.paylink = undefined
          await AccountStorage.get().updateAccount(currentAccount.completeAddress, currentAccount)
          console.log("[usePayToEmail] Original transaction marked as claimed")

          // Trigger the accountUpdated event to refresh UI
          globalEventEmitter.emitAccountUpdated()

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
  const markTransactionAsRefunded = async (
    payToEmailSecret: string,
    obsidionAccountAddress: string,
  ): Promise<boolean> => {
    try {
      const currentAccount = await AccountStorage.get().getCurrentAccount()
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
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
          console.log(
            "[usePayToEmail] Found original Pay To Email transaction, marking as refunded",
          )
          // Cast to EmailPaymentTransaction to access email-specific properties
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isRefunded = true
          // Clear the paylink since it's no longer valid
          emailTx.paylink = undefined
          await AccountStorage.get().updateAccount(currentAccount.completeAddress, currentAccount)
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
    if (!payToEmailService || !paylinkService || !obsidionWallet || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    // try {
    //   // Create transaction queue item - estimated 30s for full process
    //   const newQueueId = await transactionService.startTrackingTx(
    //     EmailPaymentActionEnum.PAY,
    //     240000,
    //     payToEmailService,
    //   )
    //   setCurrentQueueId(newQueueId)

    //   const usedToken = {
    //     symbol: selectedAsset.symbol,
    //     name: selectedAsset.name,
    //     address: selectedAsset.address,
    //     logo: selectedAsset.logo,
    //     amount: parseFloat(amount),
    //     decimals: selectedAsset.decimals,
    //     price: selectedAsset.price || 0,
    //     hasUnknownAmount: false,
    //   }

    //   // Check if email is registered and we should send directly
    //   if (isRegistered && registeredAddress) {
    //     // Direct transfer to the registered address using the service
    //     const result = await payToEmailService.sendDirectToAddress(
    //       registeredAddress,
    //       amount,
    //       selectedAsset,
    //       {
    //         email,
    //         sendOptions: await obsidionWallet?.getDefaultSendOptions(obsidionAccount.getAddress()),
    //       },
    //     )

    //     // Get transaction hash and update the existing transaction record
    //     const txHash = (await result.txHash).toString()

    //     transactionService.recordTransaction(newQueueId, txHash, EmailPaymentActionEnum.PAY, {
    //       token: { ...usedToken },
    //       recipient: registeredAddress,
    //       status: QueueStatus.PENDING,
    //     })

    //     const txResult = await result.txPromise
    //     transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txResult.txHash)

    //     //auto add the email to the address book
    //     autoAddEmailRecipient(email, registeredAddress)

    //     return {
    //       success: true,
    //       txHash: txHash.toString(),
    //       queueId: newQueueId,
    //     }
    //   } else {
    //     // Use the escrow process for unregistered emails via the service
    //     const result = await payToEmailService.createPayToEmail(
    //       email,
    //       amount,
    //       selectedAsset,
    //       await obsidionWallet?.getDefaultSendOptions(obsidionAccount.getAddress()),
    //     )

    //     // Get the initial result data
    //     const {
    //       payToEmailSecret,
    //       senderAddress,
    //       partialAddress,
    //       email: resultEmail,
    //       tokenAddress: resultTokenAddress,
    //     } = result
    //     const txHash = (await result.txHash).toString()

    //     // Generate and store the payment link
    //     const paylink = payToEmailService.generatePaymentLink(
    //       payToEmailSecret,
    //       senderAddress,
    //       partialAddress,
    //       resultTokenAddress,
    //     )

    //     transactionService.recordTransaction(newQueueId, txHash, EmailPaymentActionEnum.PAY, {
    //       token: { ...usedToken },
    //       recipient: email,
    //       payToEmailSecret,
    //       obsidionAccountAddress: senderAddress,
    //       partialAddress,
    //       tokenAddress: resultTokenAddress,
    //       paylink,
    //     })

    //     const txResult = await result.txPromise
    //     transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, txResult.txHash)

    //     return {
    //       success: true,
    //       txHash,
    //       payToEmailSecret,
    //       senderAddress,
    //       partialAddress,
    //       tokenAddress: resultTokenAddress,
    //       paymentLink: paylink,
    //       queueId: newQueueId,
    //     }
    //   }

    // } catch (error) {
    //   console.error("Failed to send payment:", error)
    //   if (currentQueueId) {
    //     // Update the existing transaction record to failed status
    //     transactionService.completeTransaction(
    //       currentQueueId,
    //       QueueStatus.FAILED,
    //       undefined,
    //       error instanceof Error ? error.message : "Unknown error",
    //     )
    //   }
    //   return {
    //     success: false,
    //     error: error instanceof Error ? error.message : "Unknown error occurred",
    //   }
    // } finally {
    //   setIsProcessing(false)
    // }
    return {
      success: false,
      error: "Failed to send payment",
    }
  }

  // Function to claim a payment
  const claimPayment = async (
    paylinkParams: PaylinkParams,
    jwt: string, //TODO: This will need to change to the raw jwt
    provider: "google" | "apple",
    nonce_preimage: bigint,
    tokenAddress: string,
    authorizationCode?: string,
  ): Promise<EmailClaimResult> => {
    if (!payToEmailService || !paylinkService || !obsidionWallet || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    // try {
    //   // Create claim transaction queue item
    //   const claimQueueId = await transactionService.startTrackingTx(
    //     EmailPaymentActionEnum.CLAIM,
    //     300000,
    //     payToEmailService,
    //   )
    //   setCurrentQueueId(claimQueueId)

    //   // Call the claim method via service
    //   const result: PayToEmailClaimTransactionResult = await payToEmailService.claimPayment(
    //     payToEmailSecret,
    //     senderAddress,
    //     partialAddress,
    //     tokenAddress,
    //     jwt,
    //     obsidionAccount,
    //     await obsidionWallet?.getDefaultSendOptions(obsidionAccount.getAddress()),
    //   )
    //   const txHash = (await result.txHash).toString()

    //   transactionService.recordTransaction(claimQueueId, txHash, EmailPaymentActionEnum.CLAIM)

    //   const txResult = await result.txPromise

    //   transactionService.completeTransaction(claimQueueId, QueueStatus.SUCCESS, txResult.txHash)

    //   // Mark the original transaction as claimed if possible
    //   if (senderAddress && payToEmailSecret) {
    //     markTransactionAsClaimed(payToEmailSecret, senderAddress)
    //   }

    //   return {
    //     success: true,
    //     txHash: txResult.txHash,
    //     queueId: claimQueueId,
    //   }
    // } catch (error) {
    //   console.error("Failed to claim payment:", error)

    //   if (currentQueueId) {
    //     transactionService.completeTransaction(
    //       currentQueueId,
    //       QueueStatus.FAILED,
    //       undefined,
    //       error instanceof Error ? error.message : "Unknown error",
    //     )
    //   }

    //   return {
    //     success: false,
    //     error: error instanceof Error ? error.message : "Unknown error occurred",
    //   }
    // } finally {
    //   setIsProcessing(false)
    // }

    return {
      success: false,
      error: "Failed to claim payment",
    }
  }

  // Function to refund a payment
  //TODO: find the type for tokenInfo
  const refundPayment = async (
    payToEmailSecret: string,
    partialAddress: string,
    emailHash: string,
    tokenAddress: string,
    paylinkParams: PaylinkParams,
    tokenInfo?: any,
  ): Promise<EmailRefundResult> => {
    if (!payToEmailService || !paylinkService || !obsidionWallet || !obsidionAccount) {
      return { success: false, error: "Payment service not initialized" }
    }

    setIsProcessing(true)

    // try {
    //   // Create refund transaction queue item
    //   const refundQueueId = await transactionService.startTrackingTx(
    //     EmailPaymentActionEnum.CLAIM_BACK,
    //     180000,
    //     payToEmailService,
    //   )
    //   setCurrentQueueId(refundQueueId)

    //   // Call refund method via the PayToEmailService
    //   const result: PayToEmailRefundTransactionResult = await payToEmailService.refundPayment(
    //     payToEmailSecret,
    //     partialAddress,
    //     obsidionAccount,
    //     await obsidionWallet?.getDefaultSendOptions(obsidionAccount.getAddress()),
    //   )
    //   const txHash = (await result.txHash).toString()

    //   transactionService.recordTransaction(
    //     refundQueueId,
    //     txHash,
    //     EmailPaymentActionEnum.CLAIM_BACK,
    //     {
    //       token: { ...tokenInfo },
    //       recipient: undefined,
    //       payToEmailSecret,
    //       obsidionAccountAddress: obsidionAccount.getAddress().toString(),
    //       partialAddress,
    //       tokenAddress: undefined,
    //       paylink: undefined,
    //     },
    //   )

    //   await result.txPromise

    //   // Update status to completed
    //   transactionService.completeTransaction(refundQueueId, QueueStatus.SUCCESS, txHash)

    //   // Mark the transaction as refunded in storage
    //   const obsidionAccountAddress = obsidionAccount.getAddress().toString()
    //   if (payToEmailSecret && obsidionAccountAddress) {
    //     markTransactionAsRefunded(payToEmailSecret, obsidionAccountAddress)
    //   }

    //   return {
    //     success: true,
    //     txHash,
    //     queueId: refundQueueId,
    //   }
    // } catch (error) {
    //   console.error("Failed to refund payment:", error)

    //   if (currentQueueId) {
    //     transactionService.completeTransaction(
    //       currentQueueId,
    //       QueueStatus.FAILED,
    //       undefined,
    //       error instanceof Error ? error.message : "Unknown error",
    //     )
    //   }

    //   return {
    //     success: false,
    //     error: error instanceof Error ? error.message : "Unknown error occurred",
    //   }
    // } finally {
    //   setIsProcessing(false)
    // }

    return {
      success: false,
      error: "Failed to refund payment",
    }
  }

  const sendPaylinkEmail = async (
    email: string,
    paylink: string,
    txHash: string,
    networkId: string,
  ): Promise<boolean> => {
    const network = (await NetworkStorage.get().getNetwork()).type
    if (network === NETWORK.SANDBOX) {
      console.log("Skipping paylink email in sandbox")
      return false
    }

    console.log("Sending paylink email to:", registryUrl)
    console.log("Paylink:", paylink)
    console.log("TxHash:", txHash)
    console.log("Email:", email)

    try {
      const response = await fetch(`${registryUrl}/api/mailgun/send-paylink`, {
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
  const generatePaymentLink = (params: PaylinkParams): Promise<string> => {
    if (!paylinkService) {
      console.error("Payment service not initialized")
      return Promise.resolve("")
    }

    // return payToEmailService.generatePaymentLink(
    //   payToEmailSecret,
    //   senderAddress,
    //   partialAddress,
    //   tokenAddress,
    // )

    return Promise.resolve("")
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
