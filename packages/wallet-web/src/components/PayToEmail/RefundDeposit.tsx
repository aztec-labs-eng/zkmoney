import { useState, useEffect } from "react"
import { AztecAddress, Fr } from "@aztec/aztec.js"
import { PartialAddress } from "@aztec/stdlib/contract"
import { AccountEscrowContract, getObsidionDeployerFPCWallet, getSponsoredFeePaymentMethod } from "@obsidion/kernel"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { Loader2, AlertCircle } from "lucide-react"
import cn from "classnames"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService, AccountStorage } from "src/backend/services"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray } from "@obsidion/kernel"
import { Transaction } from "src/types"
import { getObsidionDeployer } from "src/utils"

interface RefundDepositProps {
  emailHash: string
  escrowSecret?: string
  kernelAccountAddress?: string
  partialAddress?: string
  tokenInfo?: {
    symbol: string;
    name: string;
    address: string;
    logo: string;
    amount: number;
    decimals: number;
    price: number;
  } | null
  onSuccess?: () => void
  onCancel?: () => void
}

export function RefundDeposit({ 
  emailHash,
  escrowSecret,
  kernelAccountAddress,
  partialAddress,
  tokenInfo,
  onSuccess,
  onCancel
}: RefundDepositProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  
  // Helper to format the waiting time in a user-friendly way
  const formatWaitingPeriod = (waitingPeriodSeconds: number): string => {
    // The contract uses timestamp units, which are in seconds
    if (waitingPeriodSeconds <= 0) return "0 seconds";
    
    const hours = Math.floor(waitingPeriodSeconds / 3600);
    const minutes = Math.floor((waitingPeriodSeconds % 3600) / 60);
    const seconds = waitingPeriodSeconds % 60;
    
    const parts = [];
    if (hours > 0) parts.push(`${hours} hour${hours > 1 ? 's' : ''}`);
    if (minutes > 0) parts.push(`${minutes} minute${minutes > 1 ? 's' : ''}`);
    if (seconds > 0 && hours === 0) parts.push(`${seconds} second${seconds > 1 ? 's' : ''}`);
    
    return parts.join(', ');
  };

  // Helper to check if the email is already a hash or needs to be hashed
  const processEmailHash = (email: string): Fr => {
    // If the email looks like a hash (starts with 0x and is the right length), use it directly
    if (email.startsWith('0x') && email.length === 66) {
      console.log("[RefundDeposit] Email already appears to be a hash, using directly");
      return Fr.fromString(email);
    }
    
    // If it looks like an email address, we'll need to hash it
    if (email.includes('@')) {
      console.log("[RefundDeposit] Email appears to be an email address, hashing it");
      // Hash the email using the same process as in the Pay To Email component
      try {
        const emailBytes = stringToFixedByteArray(email, EMAIL_LEN);
        const emailFields = bytesToFields(emailBytes);
        const hash = poseidon2Hash(emailFields);
        console.log("[RefundDeposit] Email hashed successfully");
        return Fr.fromString(hash.toString());
      } catch (error) {
        console.error("[RefundDeposit] Error hashing email:", error);
        // Fall back to using the email as a string if hashing fails
        return Fr.fromString(email);
      }
    }
    
    // Default case
    return Fr.fromString(email);
  };

  // Helper function to mark a transaction as claimed
  const markTransactionAsClaimed = (escrowSecret: string, kernelAccountAddress: string) => {
    try {
      console.log("[RefundDeposit] Marking transaction as claimed");
      const currentAccount = AccountStorage.getCurrentAccount();
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
        const originalTxIndex = currentAccount.transactions.findIndex(tx => 
          tx.emailPaymentAction === "Pay To Email" &&
          tx.escrowSecret === escrowSecret &&
          tx.kernelAccountAddress === kernelAccountAddress
        );
        
        if (originalTxIndex >= 0) {
          console.log("[RefundDeposit] Found original Pay To Email transaction, marking as claimed");
          currentAccount.transactions[originalTxIndex].isClaimed = true;
          // Clear the paylink since it's no longer valid
          currentAccount.transactions[originalTxIndex].paylink = undefined;
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
          console.log("[RefundDeposit] Original transaction marked as claimed");
          
          // Trigger the accountUpdated event to refresh UI
          const event = new Event('accountUpdated');
          window.dispatchEvent(event);
          
          return true;
        } else {
          console.log("[RefundDeposit] Could not find original transaction to mark as claimed");
          return false;
        }
      }
      return false;
    } catch (error) {
      console.error("[RefundDeposit] Error marking transaction as claimed:", error);
      return false;
    }
  };

  const handleRefundDeposit = async () => {
    console.log("[RefundDeposit] Refund button clicked");
    
    if (!kernelAccount || !pxe) {
      const errorMsg = "Wallet not connected. Please connect your wallet and try again.";
      console.error(`[RefundDeposit] ${errorMsg}`);
      setError(errorMsg);
      return;
    }

    if (!escrowSecret || !partialAddress) {
      const errorMsg = "Missing escrow details. Cannot perform refund.";
      console.error(`[RefundDeposit] ${errorMsg} escrowSecret: ${!!escrowSecret}, partialAddress: ${!!partialAddress}`);
      setError(errorMsg);
      return;
    }

    if (!emailHash) {
      const errorMsg = "Missing email hash. Cannot perform refund.";
      console.error(`[RefundDeposit] ${errorMsg}`);
      setError(errorMsg);
      return;
    }

    setLoading(true);
    setError(null);

    try {

      const paymentMethod = await getSponsoredFeePaymentMethod(pxe)

      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance();
      
      // Create refund transaction queue item - estimated 20s for full process
      const refundQueueId = queueService.addToQueue("Refund Email Payment", 20000);
      
      // Create the secret Fr from stored string
      const secret = Fr.fromString(escrowSecret);
      const paddy: PartialAddress = Fr.fromString(partialAddress);
      
      // Register the escrow account with PXE
      const escrowAccount = await pxe.registerAccount(secret, paddy);
      
      // Update queue status
      queueService.updateStatus(refundQueueId, "signing", 20);
      
      // Initialize the escrow contract
      const escrowContract = await AccountEscrowContract.at(
        escrowAccount.address,
        kernelAccount
      );
      
      // Convert emailHash to field value
      const emailHashField = processEmailHash(emailHash);

      //first check the timestamp
      const obsidionAccount = await getObsidionDeployer(pxe)
      
      // Try to check if the waiting period has passed
      try {
        //todo make this check with the admin account
        const timestampCheck = await escrowContract.withWallet(obsidionAccount).methods.check_timestamp().simulate();
        console.log("[RefundDeposit] Timestamp check passed, refund is allowed");

        if (timestampCheck.error) {
          throw new Error(timestampCheck.error);
        }
        
        // If we reach here, timestamp check passed, proceed with refund
        // Call the refund_deposit method
        queueService.updateStatus(refundQueueId, "simulating", 40);
        const refundTx = await escrowContract.methods.refund_deposit(emailHashField).send({
          fee: {
            paymentMethod: paymentMethod
          }
        });
        
        queueService.updateStatus(refundQueueId, "sending", 70);
        const refundTxResult = await refundTx.wait();
        console.log("[RefundDeposit] Transaction completed with hash:", refundTxResult.txHash.toString());
        
        // Update queue status to success
        queueService.updateStatus(refundQueueId, "success", 100, undefined, refundTxResult.txHash.toString());
        
        // Create transaction record
        console.log("[RefundDeposit] Creating transaction record");
        TransactionService.createEmailPaymentTransaction(
          refundQueueId,
          refundTxResult.txHash.toString(),
          "Claim Back",
          tokenInfo, // Include token info if available
          undefined, // No recipient for refund (sent back to sender)
          escrowSecret,
          kernelAccountAddress,
          partialAddress,
          undefined
        );
        
        // Update transaction timestamp and status in account storage
        const completionTime = Date.now();
        const currentAccount = AccountStorage.getCurrentAccount();
        if (currentAccount) {
          console.log("[RefundDeposit] Looking for transaction with queueId:", refundQueueId);
          
          const txIndex = currentAccount.transactions.findIndex((tx: Transaction) => tx.queueId === refundQueueId);
          if (txIndex >= 0) {
            
            console.log("[RefundDeposit] Updating transaction record with timestamp and success status");
            currentAccount.transactions[txIndex].timestamp = completionTime;
            currentAccount.transactions[txIndex].endTime = completionTime;
            currentAccount.transactions[txIndex].status = "success";
            currentAccount.transactions[txIndex].queueId = undefined; // Remove queueId to mark as no longer active
            AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
            
            console.log("[RefundDeposit] Transaction record updated successfully");
          } else {
            console.log("[RefundDeposit] Could not find transaction with queueId:", refundQueueId);
          }
        }
        
        // Clear the stored payment data in localStorage to invalidate the PayToEmail details
        localStorage.removeItem('obsidion_email_payment_data');
        console.log("[RefundDeposit] Cleared stored payment data from localStorage");
        
        // Mark the original Pay To Email transaction as refunded
        if (kernelAccountAddress) {
          try {
            const currentAccount = AccountStorage.getCurrentAccount();
            if (currentAccount) {
              // Find the original Pay To Email transaction that matches this secret and address
              const originalTxIndex = currentAccount.transactions.findIndex(tx => 
                tx.emailPaymentAction === "Pay To Email" &&
                tx.escrowSecret === escrowSecret &&
                tx.kernelAccountAddress === kernelAccountAddress
              );
              
              if (originalTxIndex >= 0) {
                console.log("[RefundDeposit] Found original Pay To Email transaction, marking as refunded");
                currentAccount.transactions[originalTxIndex].isRefunded = true;
                // Clear the paylink since it's no longer valid
                currentAccount.transactions[originalTxIndex].paylink = undefined;
                AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
                console.log("[RefundDeposit] Original transaction marked as refunded");
              }
            }
          } catch (markError) {
            console.error("[RefundDeposit] Error while marking original transaction as refunded:", markError);
          }
        }
        
        // Call onSuccess callback if provided
        if (onSuccess) {
          console.log("[RefundDeposit] Calling onSuccess callback");
          onSuccess();
        }
      } catch (timestampError) {
        // If timestamp check fails, get the error message
        const errorMsg = timestampError instanceof Error ? timestampError.message : "Unknown error";
        console.error("[RefundDeposit] Timestamp check failed:", errorMsg);
        
        // Check different error formats
        // 1. Standard "Refund is not allowed yet" message
        if (errorMsg.includes("Refund is not allowed yet")) {
          // Handle waiting period error (existing code)
          const DEFAULT_WAITING_PERIOD = 100; // seconds, matching the contract
          const waitingTimeStr = formatWaitingPeriod(DEFAULT_WAITING_PERIOD);
          
          setError(`This payment cannot be refunded yet. Refunds are only available after a waiting period (approximately ${waitingTimeStr}) to give the recipient time to claim their payment.`);
        } 
        // 2. Handle validation error format
        else if (errorMsg.includes("invalid_type") && errorMsg.includes("functionSelector")) {
          console.log("[RefundDeposit] Detected timestamp validation error format");
          
          // This is the specific error thrown when the timestamp check fails in a particular way
          const DEFAULT_WAITING_PERIOD = 100; // seconds, matching the contract
          const waitingTimeStr = formatWaitingPeriod(DEFAULT_WAITING_PERIOD);
          
          setError(`This payment cannot be refunded yet. Refunds are only available after a waiting period (approximately ${waitingTimeStr}) to give the recipient time to claim their payment.`);
        }
        // 3. Try to parse the error if it looks like a JSON string
        else if (errorMsg.startsWith("[") || errorMsg.startsWith("{")) {
          try {
            const parsedError = JSON.parse(errorMsg);
            console.log("[RefundDeposit] Parsed error object:", parsedError);
            
            // Check if it's the validation error with invalid_type code
            const hasInvalidTypeError = Array.isArray(parsedError) && 
              parsedError.some(err => 
                err.code === "invalid_type" && 
                (err.path?.includes("functionSelector") || err.path?.some((p: string | number) => p === "functionSelector"))
              );
            
            if (hasInvalidTypeError) {
              console.log("[RefundDeposit] Detected parsed validation error for timestamp check");
              const DEFAULT_WAITING_PERIOD = 100; // seconds, matching the contract
              const waitingTimeStr = formatWaitingPeriod(DEFAULT_WAITING_PERIOD);
              
              setError(`This payment cannot be refunded yet. Refunds are only available after a waiting period (approximately ${waitingTimeStr}) to give the recipient time to claim their payment.`);
            } else {
              // Unknown parsed error format, throw it to the outer catch
              throw timestampError;
            }
          } catch (parseError) {
            // If we can't parse the JSON, treat it as an unknown error
            console.error("[RefundDeposit] Failed to parse error JSON:", parseError);
            throw timestampError;
          }
        }
        else {
          // For other timestamp-related errors, pass to the catch block
          throw timestampError;
        }
        
        // Update queue status to reflect specific error (for any waiting period error)
        try {
          queueService.updateStatus(
            refundQueueId,
            "failed",
            100,
            "Refund waiting period not over yet"
          );
        } catch (queueError) {
          console.error("[RefundDeposit] Error updating queue:", queueError);
        }
      }
    } catch (err) {
      console.error("[RefundDeposit] Failed to refund deposit:", err);
      
      const errorMessage = err instanceof Error ? err.message : "Unknown error occurred";
      
      // Handle specific error messages with user-friendly text
      // Note: "Refund is not allowed yet" is now handled in the inner try-catch
      // Check if the error indicates that the payment has already been claimed
      if (errorMessage.includes("No notes to claim for this email hash") && kernelAccountAddress && escrowSecret) {
        console.log("[RefundDeposit] Error indicates payment has already been claimed");
        
        // Mark the transaction as claimed in the account storage
        const wasMarkedAsClaimed = markTransactionAsClaimed(escrowSecret, kernelAccountAddress);
        
        if (wasMarkedAsClaimed) {
          setError("This payment has already been claimed by the recipient. It cannot be refunded.");
          
          // Update UI after a short delay
          setTimeout(() => {
            if (onCancel) {
              onCancel();
            }
          }, 3000);
        }
      }
      else {
        // Default error handling for other cases
        setError(`Failed to refund deposit: ${errorMessage}`);
        
        // Update queue item if it exists
        try {
          const queueService = TransactionQueueService.getInstance();
          const queue = queueService.getQueue();
          const refundQueueItem = queue.find(item => item.description === "Refund Email Payment");
          
          if (refundQueueItem) {
            console.log("[RefundDeposit] Updating queue item to failed state");
            queueService.updateStatus(
              refundQueueItem.id,
              "failed",
              100,
              errorMessage
            );
            
            // Set the transaction as failed in account storage
            const currentAccount = AccountStorage.getCurrentAccount();
            if (currentAccount) {
              const txIndex = currentAccount.transactions.findIndex((tx: Transaction) => tx.queueId === refundQueueItem.id);
              if (txIndex >= 0) {
                console.log("[RefundDeposit] Updating transaction record to failed status");
                currentAccount.transactions[txIndex].status = "failed";
                currentAccount.transactions[txIndex].error = errorMessage;
                currentAccount.transactions[txIndex].endTime = Date.now();
                currentAccount.transactions[txIndex].queueId = undefined; // Remove queueId to mark as no longer active
                AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
                console.log("[RefundDeposit] Transaction record updated with failed status");
              }
            }
          }
        } catch (queueError) {
          console.error("[RefundDeposit] Error updating queue:", queueError);
        }
      }
    } finally {
      setLoading(false);
      console.log("[RefundDeposit] Process finished, loading state set to false");
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 dark:bg-black/70 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-900 rounded-lg p-5 m-4 max-w-md w-full shadow-xl">
        <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-4">
          Refund Email Payment
        </h3>
        
        <div className="w-full space-y-4">
          {error && (
            <div className={`rounded-md p-4 flex items-start ${
              error.includes("cannot be refunded yet") 
                ? "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-200" 
                : error.includes("already been claimed") 
                  ? "bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-200"
                  : "bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-200"
            }`}>
              <div className="flex-shrink-0 mr-3">
                {error.includes("cannot be refunded yet") ? (
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                ) : error.includes("already been claimed") ? (
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                ) : (
                  <AlertCircle className="h-5 w-5" />
                )}
              </div>
              <div>
                <p className="font-medium">
                  {error.includes("cannot be refunded yet") 
                    ? "Waiting Period Active" 
                    : error.includes("already been claimed") 
                      ? "Payment Already Claimed" 
                      : "Error"}
                </p>
                <p className="text-sm mt-1">{error}</p>
                {error.includes("cannot be refunded yet") && (
                  <p className="text-xs mt-2 text-amber-600 dark:text-amber-300">
                    Try again later when the waiting period has elapsed.
                  </p>
                )}
              </div>
            </div>
          )}
          
          <p className="text-gray-600 dark:text-gray-400 text-sm">
            This will refund the tokens back to your wallet. Only use this if the recipient has not claimed the payment.
          </p>
          
          {/* {loading && (
            <div className="my-4 py-2 px-4 bg-blue-50 dark:bg-blue-900/20 text-blue-800 dark:text-blue-200 rounded">
              <p className="text-sm font-medium">Current step: {step}</p>
              <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 mt-2">
                <div 
                  className="bg-blue-600 h-2 rounded-full"
                  style={{ width: step === "initial" ? "5%" :
                          step === "initializing" ? "10%" :
                          step === "creating_account_keys" ? "20%" :
                          step === "registering_account" ? "30%" :
                          step === "initializing_contract" ? "40%" :
                          step === "preparing_transaction" ? "60%" :
                          step === "sending_transaction" ? "80%" :
                          step === "creating_record" ? "90%" :
                          step === "completed" ? "100%" : "50%" }}
                ></div>
              </div>
            </div>
          )} */}
          
          <div className="flex gap-2 mt-4">
            <button
              onClick={onCancel}
              className="px-4 py-2 text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-500 dark:focus:ring-gray-400 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors"
            >
              Cancel
            </button>
            
            <button
              onClick={handleRefundDeposit}
              disabled={loading}
              className={cn(
                "flex-1 px-4 py-2 flex items-center justify-center rounded-md transition-colors",
                loading
                  ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                  : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900"
              )}
            >
              {loading ? (
                <div className="flex items-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Processing...
                </div>
              ) : (
                "Claim Back Payment"
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
