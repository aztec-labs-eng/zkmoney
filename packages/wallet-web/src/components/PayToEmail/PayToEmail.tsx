import { useState, useEffect } from "react"
import { Mail, SendIcon, Loader2, Copy, CheckCheck, Share2, CheckCircle, AlertCircle } from "lucide-react"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AssetDropdown } from "../AssetDropdown"
import { Asset } from "src/types"
import { AccountEscrowContract, bytesToFields, EMAIL_LEN, stringToFixedByteArray, getSponsoredFeePaymentMethod } from "@obsidion/kernel"
import { AztecAddress, BatchCall, deriveKeys, Fr, SponsoredFeePaymentMethod, TxStatus, Wallet } from "@aztec/aztec.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService } from "src/backend/services"
import { AccountStorage } from "src/backend"
import { Transaction } from "src/types"
import { useEmail } from "src/hooks/useEmail"

// Email validation regex
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function PayToEmail() {
  const [email, setEmail] = useState("")
  const [amount, setAmount] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const { kernelAccount } = useAccountContext()
  const { assets, loadAssets } = useAssetContext()
  const { pxe } = useNetworkContext()
  const [selectedAsset, setSelectedAsset] = useState(assets?.[0] || null)
  const [escrowSecret, setEscrowSecret] = useState<string | null>(null)
  const [kernelAccountAddress, setKernelAccountAddress] = useState<string | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [partialAddress, setPartialAddress] = useState("")
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)
  const [copiedPaylink, setCopiedPaylink] = useState(false)
  const [generatedPaylink, setGeneratedPaylink] = useState<string | null>(null)
  
  // Add emailRegistry service
  const { emailRegistryService } = useEmail()
  const [emailLookupStatus, setEmailLookupStatus] = useState<{ success: boolean; message: string; address?: string } | null>(null)
  const [isCheckingEmail, setIsCheckingEmail] = useState(false)
  
  // Add effect to update selectedAsset when assets are loaded
  useEffect(() => {
    if ((!assets || assets.length === 0) && loadAssets) {
      // If assets are empty or null, try to load them
      console.log("PayToEmail: Assets not found, attempting to load assets")
      loadAssets()
    } else if (assets && assets.length > 0 && !selectedAsset) {
      setSelectedAsset(assets[0]);
      console.log("Setting initial selectedAsset:", assets[0].symbol);
    }
  }, [assets, selectedAsset, loadAssets]);
  
  // Load stored paylink data on component mount
  useEffect(() => {
    const storedPaymentData = localStorage.getItem('obsidion_email_payment_data');
    if (storedPaymentData) {
      try {
        const parsedData = JSON.parse(storedPaymentData);
        setEscrowSecret(parsedData.escrowSecret || null);
        setKernelAccountAddress(parsedData.kernelAccountAddress || null);
        setPartialAddress(parsedData.partialAddress || "");
        setGeneratedPaylink(parsedData.generatedPaylink || null);
        setSuccess(true);
      } catch (e) {
        console.error("Failed to parse stored payment data:", e);
        // Clear invalid data
        localStorage.removeItem('obsidion_email_payment_data');
      }
    }
  }, []);
  
  // instead just clear the status when email changes
  useEffect(() => {
    if (EMAIL_REGEX.test(email)) {
      setEmailLookupStatus(null);
    }
  }, [email]);

  const handleCheckEmail = async (force = false) => {
    if (!emailRegistryService || !EMAIL_REGEX.test(email) || (isCheckingEmail && !force)) {
      return;
    }
    
    setIsCheckingEmail(true);
    setEmailLookupStatus(null);
    
    try {
      const associatedAddress = await emailRegistryService.getRegisteredAddress(email);
      
      if (associatedAddress) {
        // Register the address with PXE
        const aztecAddress = AztecAddress.fromString(associatedAddress);
        await pxe?.registerSender(aztecAddress);
        
        setEmailLookupStatus({
          success: true,
          message: `Address found: Tokens will be sent directly to ${email}`,
          address: associatedAddress
        });
      } else {
        setEmailLookupStatus({
          success: false,
          message: "Email not registered - will create a paylink"
        });
      }
    } catch (err: unknown) {
      console.error("Failed to check email registry:", err);
      
      setEmailLookupStatus({
        success: false,
        message: typeof err === 'object' && err !== null && 'message' in err 
          ? String(err.message) 
          : "Failed to check email registry"
      } as { success: boolean; message: string });
    } finally {
      setIsCheckingEmail(false);
    }
  };
  
  // New function to send directly to an address
  const sendDirectToAddress = async (address: string, amount: string, asset: Asset) => {
    if (!kernelAccount || !pxe) {
      console.error("[PayToEmail] Missing kernelAccount or pxe");
      throw new Error("Missing account or connection");
    }
    
    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance();
      
      // Create transaction queue item
      const txQueueId = queueService.addToQueue(`Send ${amount} ${asset.symbol} to ${email}`, 20000);
      
      // Convert amount string to BigInt based on token decimals
      let sendAmount: bigint;
      try {
        const floatAmount = parseFloat(amount);
        if (isNaN(floatAmount) || floatAmount <= 0) {
          throw new Error("Invalid amount");
        }
        const amountWithDecimals = floatAmount * (10 ** asset.decimals);
        sendAmount = BigInt(Math.floor(amountWithDecimals));
      } catch (amountError) {
        queueService.updateStatus(txQueueId, "failed", 100, "Invalid amount format");
        throw new Error("Invalid amount format");
      }
      
      // Get fee payment method
      const paymentMethod: any = await getSponsoredFeePaymentMethod(pxe);
      
      // Update status
      queueService.updateStatus(txQueueId, "signing", 20);
      
      // Make token instance
      const tokenInstance = await TokenContract.at(
        AztecAddress.fromString(asset.address),
        kernelAccount as Wallet
      );
      
      // Create transfer tx
      const transferMethod = tokenInstance.methods.transfer(
        AztecAddress.fromString(address),
        sendAmount
      );
      
      queueService.updateStatus(txQueueId, "simulating", 40);
      
      // Send transaction
      const tx = await transferMethod.send({ fee: { paymentMethod: paymentMethod } });
      
      queueService.updateStatus(txQueueId, "sending", 70);
      
      // Wait for transaction receipt
      const receipt = await tx.wait();
      const txHash = receipt.txHash.toString();
      
      // Update status based on result
      if (receipt.status === TxStatus.SUCCESS) {
        queueService.updateStatus(txQueueId, "success", 100, undefined, txHash);
        
        // Create transaction record
        TransactionService.addTokenTransaction(
          "send",
          {
            symbol: asset.symbol,
            name: asset.name,
            address: asset.address,
            logo: asset.logo,
            amount: parseFloat(amount),
            decimals: asset.decimals,
            price: asset.price || 0
          },
          "success",
          txHash,
          address,
          email
        );
        
        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(txQueueId, "success", Date.now());
        
        return { txHash };
      } else {
        queueService.updateStatus(txQueueId, "failed", 100, "Transaction failed");
        throw new Error("Transaction failed");
      }
    } catch (error: unknown) {
      console.error("[PayToEmail] Error sending direct payment:", error);
      throw error;
    }
  };

  const payToEmail = async (email: string, amount: string, asset: Asset) => {
    
    if(!kernelAccount || !pxe) {
      console.error("[PayToEmail] Missing kernelAccount or pxe")
      return
    }

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()
      
      // Create deployment transaction queue item - estimated 30s for full process
      const deployQueueId = queueService.addToQueue(`Creating paylink for ${email}`, 30000)
      
      // Validate email length
      if (email.length > 64) {
        console.warn("[PayToEmail] Email is longer than 64 characters, it will be truncated")
      }
      
      // Using any type to avoid type mismatch between different versions
      const paymentMethod: any = await getSponsoredFeePaymentMethod(pxe)

      // Store the kernel account address
      const kernelAddressStr = kernelAccount.getAddress().toString()
      setKernelAccountAddress(kernelAddressStr)
      const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
      const emailFields = bytesToFields(emailBytes)
      const emailHash = poseidon2Hash(emailFields)
      
      const secret = Fr.random()
      const secretStr = secret.toString()
      setEscrowSecret(secretStr)
      
      const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
      
      // Update status to signing
      
      // Convert amount string to BigInt based on token decimals
      let send_amount: bigint;
      try {
        // Parse the amount as a float
        const floatAmount = parseFloat(amount);
        if (isNaN(floatAmount) || floatAmount <= 0) {
          console.warn("[PayToEmail] Invalid amount, using default amount");
          send_amount = BigInt(10) ** BigInt(asset.decimals);
        } else {
          const amountWithDecimals = floatAmount * (10 ** asset.decimals);
          send_amount = BigInt(Math.floor(amountWithDecimals));
        }
      } catch (amountError) {
        console.error("[PayToEmail] Error converting amount, using default:", amountError);
        send_amount = BigInt(10) ** BigInt(asset.decimals);
      }
      

      // Initialize the deployment method
      const deployMethod = AccountEscrowContract.deployWithPublicKeys(
        escrowPublicKeys,
        kernelAccount as Wallet,
        send_amount,
        emailHash,
        AztecAddress.fromString(asset.address)
      )

      // Register the not-yet-deployed contract
      const escrowContract = await deployMethod.register({ skipClassRegistration: true })
      
      // Get the address that the contract will have once deployed
      const escrowAddress = escrowContract.address

      const escrowPartialAddress = await escrowContract.partialAddress
      const partialAddressStr = escrowPartialAddress.toString()
      setPartialAddress(partialAddressStr)
      
      // Register the contract account with PXE
      await pxe.registerAccount(secret, escrowPartialAddress)

      //make an instance of the token for the user
      const tokenInstance = await TokenContract.at(AztecAddress.fromString(asset.address), kernelAccount as Wallet)
      
      // Update deployment status to simulating 
      
      // Create the transfer call
      const transferMethod = tokenInstance.withWallet(kernelAccount).methods.transfer(
        escrowAddress, 
        send_amount, 
      )
      
      // Batch the deployment and transfer together
      try {
        
        // First execute the deployment separately
        const deployTx = await new BatchCall(kernelAccount, [deployMethod, transferMethod])
        queueService.updateStatus(deployQueueId, "signing", 10)
        queueService.updateStatus(deployQueueId, "simulating", 60)

        const deployTxSend = await deployTx.send({ fee: { paymentMethod: paymentMethod } })
        queueService.updateStatus(deployQueueId, "sending", 80)

        
        const deployTxResult = await deployTxSend.wait();
        
        // Get current time for successful completion
        const completionTime = Date.now();
        
        // Update deployment status to success and get tx hash
        queueService.updateStatus(deployQueueId, "success", 100, undefined, deployTxResult.txHash.toString())
        
        // Create transaction record
        TransactionService.createEmailPaymentTransaction(
          deployQueueId,
          deployTxResult.txHash.toString(),
          "Pay To Email",
          {
            symbol: asset.symbol,
            name: asset.name,
            address: asset.address,
            logo: asset.logo,
            amount: parseFloat(amount), // Include the amount sent
            decimals: asset.decimals,
            price: asset.price || 0
          },
          email, // Using email as recipient
          secretStr, // escrowSecret
          kernelAddressStr, // kernelAccountAddress
          partialAddressStr, // partialAddress
          generatedPaylink || undefined // paylink (might be undefined at this point)
        )
        
        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(deployQueueId, "success", Date.now());
        
      } catch (batchError: unknown) {
        console.error("[PayToEmail] Batch execution failed:", batchError);
        
        // Update queue item to failed state
        queueService.updateStatus(
          deployQueueId, 
          "failed", 
          100, 
          batchError instanceof Error ? batchError.message : "Unknown batch error"
        )
        
        // Additional error diagnostics for debugging
        if (batchError instanceof Error) {
          console.error("[PayToEmail] Error details:", {
            name: batchError.name,
            message: batchError.message,
            stack: batchError.stack
          });
          
          // Rethrow the error to be handled by the outer catch block
          throw new Error(`Batch call failed: ${batchError.message}`);
        } else {
          // Rethrow the error with a generic message for non-Error objects
          throw new Error(`Batch call failed: Unknown batch error`);
        }
      }
      
      return { escrowSecret: secretStr, kernelAccountAddress: kernelAddressStr }
    } catch (error) {
      console.error("[PayToEmail] Error during payment process:", error)
      throw error
    }
  }

  const handleSend = async () => {
    if (!email) {
      setError("Please enter an email address")
      return
    }

    if (!amount || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      setError("Please enter a valid amount")
      return
    }

    if (!selectedAsset) {
      setError("Please select an asset to send")
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Check if email is registered and we should send directly
      if (emailLookupStatus?.success && emailLookupStatus.address) {
        // Direct transfer to the registered address
        await sendDirectToAddress(emailLookupStatus.address, amount, selectedAsset);
        setSuccess(true);
      } else {
        // Use the escrow process for unregistered emails
        // Call the actual payment function
        const parsedAmount = parseFloat(amount).toString()
        await payToEmail(email, parsedAmount, selectedAsset)
        
        // Automatically generate the payment link after successful payment
        const paylink = generatePaylink()
        
        // Set the success state
        setSuccess(true)
        
        // Store the payment data when successful
        if (escrowSecret && kernelAccountAddress && partialAddress && paylink) {
          const paymentData = {
            escrowSecret,
            kernelAccountAddress,
            partialAddress,
            generatedPaylink: paylink,
            timestamp: Date.now()
          };
          localStorage.setItem('obsidion_email_payment_data', JSON.stringify(paymentData));
        }
      }
    } catch (err) {
      console.error("Failed to send payment:", err)
      setError("Failed to send payment. Please try again.")
      setEscrowSecret(null)
      setKernelAccountAddress(null)
    } finally {
      setLoading(false)
    }
  }

  const copyToClipboard = async (text: string, setIsCopied: (copied: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    // Only allow numbers and a single decimal point
    if (value === "" || /^[0-9]*\.?[0-9]*$/.test(value)) {
      setAmount(value)
    }
  }

  const amountValue = parseFloat(amount) || 0
  const dollarValue = selectedAsset ? (amountValue * (selectedAsset.price || 0)).toFixed(2) : "0.00"

  const generatePaylink = () => {
    if (!escrowSecret || !kernelAccountAddress || !partialAddress) {
      console.error("Cannot generate paylink: missing required information")
      return null
    }

    // Create base URL with origin only
    const baseUrl = window.location.origin
    
    // Create URL parameters
    const params = new URLSearchParams()
    params.append('secret', escrowSecret)
    params.append('sender', kernelAccountAddress)
    params.append('partial', partialAddress)
    const queryString = params.toString()
    
    // Generate multiple possible URL formats to handle different router configurations
    // The correct one will be used by the browser, rest will fail gracefully
    let paylink = `${baseUrl}/email_payments?${queryString}` // Hash routing (most common)
    
    // Log all options for debugging
    console.log("[PayToEmail] Generated payment link:", paylink)
    
    // Store the payment data in localStorage
    const paymentData = {
      escrowSecret,
      kernelAccountAddress,
      partialAddress,
      generatedPaylink: paylink,
      timestamp: Date.now()
    };
    localStorage.setItem('obsidion_email_payment_data', JSON.stringify(paymentData));
    
    // Also update the transaction record if it exists
    try {
      const currentAccount = AccountStorage.getCurrentAccount();
      if (currentAccount) {
        // Find the most recent Pay To Email transaction
        const txIndex = currentAccount.transactions.findIndex(tx => 
          tx.emailPaymentAction === "Pay To Email" &&
          tx.escrowSecret === escrowSecret &&
          tx.kernelAccountAddress === kernelAccountAddress
        );
        
        if (txIndex >= 0) {
          currentAccount.transactions[txIndex].paylink = paylink;
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
          console.log("[PayToEmail] Updated transaction record with payment link");
        }
      }
    } catch (error) {
      console.error("[PayToEmail] Error updating transaction record:", error);
    }
    
    setGeneratedPaylink(paylink)
    return paylink
  }

  const handleSharePaylink = async () => {
    const link = generatedPaylink || generatePaylink()
    if (!link) return

    // Use Web Share API if available
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Claim your payment',
          text: 'Click this link to claim your payment on Obsidion',
          url: link
        })
        console.log('Paylink shared successfully')
      } catch (err) {
        console.error('Error sharing paylink:', err)
        // Fall back to copying to clipboard
        copyToClipboard(link, setCopiedPaylink)
      }
    } else {
      // Fall back to copying to clipboard
      copyToClipboard(link, setCopiedPaylink)
    }
  }

  // Add function to clear stored payment data
  const clearStoredPaymentData = () => {
    localStorage.removeItem('obsidion_email_payment_data');
    setSuccess(false);
    setEscrowSecret(null);
    setKernelAccountAddress(null);
    setPartialAddress("");
    setGeneratedPaylink(null);
    setEmail("");
    setAmount("");
  }

  return (
    <div className="w-full max-w-md mx-auto">
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm overflow-hidden">
        {/* Header */}
        <div className="p-6 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200 text-center">
            {success ? "Payment Sent" : "Pay to Email"}
          </h2>
          <p className="mt-1 text-center text-gray-600 dark:text-gray-400">
            {success ? "Your payment has been sent successfully" : "Send assets to someone using their email address"}
          </p>
        </div>

        {/* Content */}
        <div className="p-6">
          {error && (
            <div className="mb-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          {success ? (
            <div className="space-y-6">
              <div className="flex justify-center">
                <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center">
                  <CheckCircle className="h-8 w-8 text-green-500 dark:text-green-400" />
                </div>
              </div>

              {/* Only show payment link if we used the escrow flow */}
              {escrowSecret && (
                <div className="bg-purple-50 dark:bg-blue-900/30 rounded-lg p-5 border border-purple-200 dark:border-blue-800">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-medium text-gray-800 dark:text-gray-200 flex items-center">
                      <Share2 className="h-5 w-5 mr-2 text-purple-500 dark:text-blue-400" />
                      Payment Link
                    </h3>

                    <button
                      onClick={() => generatedPaylink && copyToClipboard(generatedPaylink, setCopiedPaylink)}
                      className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700"
                      title="Copy to clipboard"
                    >
                      {copiedPaylink ? (
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      ) : (
                        <Copy className="h-5 w-5" />
                      )}
                    </button>
                  </div>

                  {generatedPaylink ? (
                    <>
                      <div className="bg-white dark:bg-gray-700 p-3 rounded-md border border-gray-200 dark:border-gray-600 mb-4">
                        <p className="font-mono text-xs text-gray-800 dark:text-gray-200 break-all">{generatedPaylink}</p>
                      </div>

                      <div className="flex space-x-2">
                        <button
                          onClick={handleSharePaylink}
                          className="flex-1 py-2 px-4 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center"
                        >
                          <Share2 className="h-4 w-4 mr-2" />
                          Share Link
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      onClick={generatePaylink}
                      className="w-full py-2 px-4 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors flex items-center justify-center"
                    >
                      <Share2 className="h-4 w-4 mr-2" />
                      Generate Payment Link
                    </button>
                  )}
                </div>
              )}

              <div className="bg-gray-50 dark:bg-gray-700 rounded-md p-4 text-sm">
                <h4 className="font-medium text-gray-800 dark:text-gray-200 mb-2">Payment Details</h4>
                <div className="space-y-1 text-gray-600 dark:text-gray-400">
                  <p>
                    Recipient: <span className="font-medium">{email}</span>
                  </p>
                  <p>
                    Amount:{" "}
                    <span className="font-medium">
                      {amount} {selectedAsset?.symbol || "ETH"}
                    </span>
                  </p>
                  <p>
                    Value: <span className="font-medium">${dollarValue}</span>
                  </p>
                </div>
              </div>

              <button
                onClick={clearStoredPaymentData}
                className="w-full py-2 px-4 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Send Another Payment
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Recipient Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="recipient@example.com"
                  disabled={loading}
                  className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                />
                
                {/* Email registry status and check button */}
                {EMAIL_REGEX.test(email) && (
                  <div className="flex items-center justify-between mt-1">
                    {isCheckingEmail ? (
                      <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center">
                        <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                        Checking email registry...
                      </div>
                    ) : (
                      <button
                        onClick={() => handleCheckEmail(true)}
                        disabled={loading}
                        className="w-full text-sm py-1 px-3 mt-1 bg-purple-100 dark:bg-blue-900 text-purple-700 dark:text-blue-300 rounded hover:bg-purple-200 dark:hover:bg-blue-800 transition-colors"
                      >
                        Check Email Registry
                      </button>
                    )}
                  </div>
                )}
                
                {emailLookupStatus && (
                  <div className={`text-xs rounded p-2 ${
                    emailLookupStatus.success 
                      ? "bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400" 
                      : "bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400"
                  }`}>
                    <div className="flex items-center">
                      {emailLookupStatus.success 
                        ? <CheckCircle className="w-3 h-3 mr-1" />
                        : <AlertCircle className="w-3 h-3 mr-1" />
                      }
                      {emailLookupStatus.message}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Asset</label>
                {selectedAsset && assets ? (
                  <AssetDropdown selectedAsset={selectedAsset} assets={assets} onAssetSelect={setSelectedAsset} />
                ) : (
                  <div className="p-2 text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md">
                    No assets available
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Amount</label>
                <div className="space-y-1">
                  <input
                    type="text"
                    placeholder="0.00"
                    value={amount}
                    onChange={handleAmountChange}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500"
                  />
                  {amount && <p className="text-xs text-gray-500 dark:text-gray-400 pl-1">≈ ${dollarValue}</p>}
                </div>
              </div>

              <button
                onClick={handleSend}
                disabled={loading || !email || !amount || !selectedAsset || isCheckingEmail}
                className={cn(
                  "w-full mt-4 px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !email || !amount || !selectedAsset || isCheckingEmail
                    ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900",
                )}
              >
                {loading ? (
                  <div className="flex items-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Sending...
                  </div>
                ) : (
                  <div className="flex items-center">
                    <SendIcon className="mr-2 h-4 w-4" />
                    Send Payment
                  </div>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
