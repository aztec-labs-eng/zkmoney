import { useState, useEffect } from "react"
import { Mail, ArrowDownToLine, Loader2, Copy, CheckCheck, Info, AlertCircle, CheckCircle } from "lucide-react"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AccountEscrowContract, getSponsoredFeePaymentMethod, stringToFixedByteArray, bytesToFields, EMAIL_LEN, prepareJwtFromGoogle, PublicKeyRegistry, JwtInput, SponsoredFeePaymentMethod } from "@obsidion/kernel"
import { AztecAddress, Fr, Wallet, BatchCall, deriveKeys, UniqueNote } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { CredentialResponse, GoogleLogin } from "@react-oauth/google"
import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress } from "@aztec/stdlib/keys"
import { useEmail } from "src/hooks"
import { useLocation, useNavigate } from "react-router-dom"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService } from "src/backend/services"
import { AccountStorage } from "src/backend"
import { Transaction } from "src/types"
import { NotesFilter } from "@aztec/stdlib/note"


export function ClaimFromEmail() {
  const location = useLocation()
  const navigate = useNavigate()
  const [email, setEmail] = useState("")
  const [copied, setCopied] = useState(false)
  const [emailVerified, setEmailVerified] = useState(false)
  const [step, setStep] = useState("verify")
  const [escrowSecret, setEscrowSecret] = useState("")
  const [senderAddress, setSenderAddress] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const [receivedAmount, setReceivedAmount] = useState<string | null>(null)
  const [tokenSymbol, setTokenSymbol] = useState<string | null>(null)
  const [copiedTxId, setCopiedTxId] = useState(false)
  const [txId, setTxId] = useState<string | null>(null)
  const [nonce, setNonce] = useState<string | null>(null)
  const [nonceLoading, setNonceLoading] = useState(true)
  const [jwt, setJwt] = useState<JwtInput | null>(null)
  const [partialAddress, setPartialAddress] = useState("")
  const { emailRegistryService } = useEmail()
  const [showNotification, setShowNotification] = useState(false)
  const [nonceRetries, setNonceRetries] = useState(0)
  const [fromPaylink, setFromPaylink] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)

  // Parse URL parameters on component mount
  useEffect(() => {
    // Get query parameters from both standard URL and hash-based routing
    const searchParams = new URLSearchParams(location.search)
    // Also check hash fragment for parameters in case of hash-based routing
    const hashParams = location.hash ? new URLSearchParams(location.hash.split('?')[1] || '') : new URLSearchParams()
    
    // Try to get params from either source
    const secretParam = searchParams.get('secret') || hashParams.get('secret')
    const senderParam = searchParams.get('sender') || hashParams.get('sender')
    const partialAddressParam = searchParams.get('partial') || hashParams.get('partial')

    
    if (secretParam && senderParam && partialAddressParam) {
      setEscrowSecret(secretParam)
      setSenderAddress(senderParam)
      setPartialAddress(partialAddressParam)
      setFromPaylink(true)
      
      // We've pre-filled the parameters but still need email verification
      // Don't auto-set emailVerified or step
      
      // Clean the URL without reloading the page
      navigate(location.pathname, { replace: true })
    }
  }, [location, navigate])

  // Effect to hide notification after delay
  useEffect(() => {
    let notificationTimer: ReturnType<typeof setTimeout>;
    if (showNotification) {
      notificationTimer = setTimeout(() => {
        setShowNotification(false);
      }, 5000); // Hide after 5 seconds
    }
    return () => {
      if (notificationTimer) clearTimeout(notificationTimer);
    };
  }, [showNotification]);

  useEffect(() => {
    const getNonce = async () => {
      if (!pxe) return
      try {
        setNonceLoading(true)
        const blockNumber = await pxe.getBlockNumber()
        const nonceValue = blockNumber.toString()
        setNonce(nonceValue)
      } catch (err) {
        setError("Failed to initialize email verification. Please reload the page.")
      } finally {
        setNonceLoading(false)
      }
    }
    getNonce()
  }, [pxe, nonceRetries])

  const handleGoogleSuccess = async (credentialResponse: CredentialResponse) => {
    if (!kernelAccount || !pxe) {
      setError("Wallet not initialized")
      return
    }

    if (!credentialResponse.credential) {
      setError("No credential received from Google")
      return
    }

    if (!nonce) {
      setError("Nonce not initialized. Please refresh the page.")
      return
    }

    setLoading(true)
    setError(null)
    try {
      const publicKeyRegistry = new PublicKeyRegistry()
      
      // Process the JWT from Google
      const {
        input,
        subHash,
        emailHash: preEmailHash,
      } = await prepareJwtFromGoogle(credentialResponse.credential, publicKeyRegistry)
      setJwt(input)
      
      // Extract email from the credential response
      try {
        const decodedToken = JSON.parse(atob(credentialResponse.credential.split('.')[1]));
        if (decodedToken.email) {
          setEmail(decodedToken.email);
        }
      } catch (parseErr) {
        console.error("[ClaimFromEmail] Could not extract email from token:", parseErr);
      }
      
      // Set email as verified and move to the details step
      setEmailVerified(true)
      setStep("details")
      
    } catch (err) {
      console.error("[ClaimFromEmail] Failed to verify email:", err)
      setError("Failed to verify email. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  const claimFromEmail = async (escrowSecretStr: string, senderAddressStr: string, partialAddressStr: string) => {
    console.log("[ClaimFromEmail] Starting claim process with escrow secret:", escrowSecretStr)
    
    if(!kernelAccount || !pxe || !emailRegistryService || !jwt) {
      console.error("[ClaimFromEmail] Missing kernelAccount, pxe, or email hash")
      return
    }

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()
      
      // Create claim transaction queue item - estimated 30s
      const claimQueueId = queueService.addToQueue(`Claim Payment using paylink`, 30000)
      queueService.updateStatus(claimQueueId, "signing", 10)
      
      const paymentMethod = await getSponsoredFeePaymentMethod(pxe)

      const emailRegistry = await emailRegistryService.getEmailRegistry()
      const registryAddress = emailRegistry.address

      const secret = Fr.fromString(escrowSecretStr)
      const paddy : PartialAddress = Fr.fromString(partialAddressStr)
      const sender = AztecAddress.fromString(senderAddressStr)

      // Update status to processing
      queueService.updateStatus(claimQueueId, "proving", 30)

      
      try {
        // Register account with PXE
        try {
          await pxe.registerAccount(secret, paddy)
          await pxe.registerSender(sender)
        } catch (registrationError) {
          console.error("[ClaimFromEmail] Error registering account or sender:", registrationError)
          throw new Error("Failed to register account or sender. Please check your credentials and try again.")
        }

        const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
        const escrowAddress = await computeAddress(escrowPublicKeys, paddy)
        
        // Skip note retrieval - we'll proceed directly with the claim
        // Just use default token info since we can't retrieve from notes
        //TODO: need to get token info from the contract
        
        
        const escrowInstance = await AccountEscrowContract.at(escrowAddress, kernelAccount as Wallet)

        // Update status to simulating
        queueService.updateStatus(claimQueueId, "simulating", 60)
        
        try {
          // Prepare the claim transaction
          const claimTx = escrowInstance.methods.claim(jwt as any, registryAddress)
          
          // Update status to sending
          queueService.updateStatus(claimQueueId, "sending", 80)

          
          // Now execute the transaction
          const claimResult = await claimTx.send({ fee: { paymentMethod: paymentMethod } }).wait()
          
          // Get current time for successful completion
          const completionTime = Date.now()
          
          // Update status to success
          queueService.updateStatus(claimQueueId, "success", 100, undefined, claimResult.txHash?.toString())
          
          // Record transaction in history with minimal token information
          TransactionService.createEmailPaymentTransaction(
            claimQueueId,
            claimResult.txHash?.toString() || "",
            "Claim With Email",
            null,
            ""
          )
          
          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(claimQueueId, "success", completionTime)
          
          console.log(claimResult)
          
          // Set success data for display - with minimal information
          setTxId(claimResult.txHash?.toString() || "Transaction completed")
          // Clear these values so they don't show in the UI
          setReceivedAmount(null)
          setTokenSymbol(null)

          // Show success notification
          return {
            success: true,
            txId: claimResult.txHash?.toString() || "Transaction completed"
          }
        } catch (simulationError: any) {
          console.error("[ClaimFromEmail] Simulation or execution error:", simulationError)
          
          // Handle simulation error specifically
          let errorMessage = simulationError.message || "Transaction simulation failed"
          
          // Check for the "No notes to claim" error specifically
          if (errorMessage.includes("No notes to claim for this email hash")) {
            errorMessage = "No funds available to claim. This payment may have already been claimed, refunded, or for another email.";
          } else if (errorMessage.includes("unable to be added to state")) {
            errorMessage = "Transaction simulation failed. This could be because the funds have already been claimed or there's an issue with the claim with email contract.";
          }
          
          queueService.updateStatus(claimQueueId, "failed", 100, errorMessage)
          throw new Error(errorMessage)
        }
      } catch (setupError) {
        console.error("[ClaimFromEmail] Setup error:", setupError)
        queueService.updateStatus(
          claimQueueId,
          "failed",
          100,
          setupError instanceof Error ? setupError.message : "Failed to set up claim process"
        )
        throw setupError
      }
    } catch (error) {
      console.error("[ClaimFromEmail] Claim process error:", error)
      throw error
    }
  }

  const handleClaim = async () => {
    if (!escrowSecret) {
      setError("Please enter the email claim secret")
      return
    }

    if (!senderAddress) {
      setError("Please enter the sender address")
      return
    }

    if (!partialAddress) {
      setError("Please enter the partial address")
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Call the actual claim function
      const result = await claimFromEmail(escrowSecret, senderAddress, partialAddress)
      
      // Set the success state
      setSuccess(true)
      setStep("success")
      
      // Show success notification popup
      setShowNotification(true)
    } catch (err: any) {
      console.error("Failed to claim payment:", err)
      
      // Format error message more user-friendly
      let errorMessage = err instanceof Error ? err.message : 'Unknown error';
      
      // If this specific error occurs, display a more user-friendly message
      if (errorMessage.includes("No notes to claim for this email hash")) {
        errorMessage = "No funds available to claim. This payment may have already been claimed or refunded.";
      }
      
      setError(`Failed to claim payment: ${errorMessage}`)
    } finally {
      setLoading(false)
    }
  }

  const copyToClipboard = async (text: string | null, setIsCopied: (copied: boolean) => void) => {
    try {
      if (text === null) return;
      await navigator.clipboard.writeText(text)
      setIsCopied(true)
      setTimeout(() => setIsCopied(false), 2000)
    } catch (err) {
      console.error("Failed to copy text: ", err)
    }
  }

  const handleRetryNonce = () => {
    setNonceRetries(prev => prev + 1)
    setError(null)
  }

  const reset = () => {
    setStep("verify")
    setEmail("")
    setEmailVerified(false)
    setEscrowSecret("")
    setSenderAddress("")
    setPartialAddress("")
    setTxId("")
    setError(null)
  }

  return (
    <div className="w-full max-w-md mx-auto">
      {/* Success notification */}
      {showNotification && (
        <div className="fixed top-4 right-4 z-50 bg-green-100 dark:bg-green-900/50 border border-green-200 dark:border-green-800 shadow-md rounded-md p-4 max-w-sm">
          <div className="flex items-start">
            <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400 mr-3 mt-0.5" />
            <div>
              <h4 className="font-medium text-green-800 dark:text-green-200">Payment Claimed Successfully</h4>
              <p className="text-sm text-green-700 dark:text-green-300 mt-1">
                Your payment has been successfully claimed to your wallet.
              </p>
            </div>
          </div>
        </div>
      )}
      
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm overflow-hidden">
        {/* Header */}
        <div className="p-6 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200 text-center">
            {step === "verify" && "Verify Your Email"}
            {step === "details" && "Enter Payment Details"}
            {step === "success" && "Payment Claimed"}
          </h2>
          <p className="mt-1 text-center text-gray-600 dark:text-gray-400">
            {step === "verify" && "Verify your email to claim your payment"}
            {step === "details" && "Enter payment details to complete the claim"}
            {step === "success" && "Your payment has been successfully claimed"}
          </p>
        </div>

        {/* Content */}
        <div className="p-6">
          {error && (
            <div className="mb-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          {step === "verify" && (
            <div className="space-y-6">
              <div className="flex justify-center">
                <div className="w-16 h-16 rounded-full bg-purple-100 dark:bg-blue-900/50 flex items-center justify-center">
                  <ArrowDownToLine className="h-8 w-8 text-purple-500 dark:text-blue-500" />
                </div>
              </div>
              
              <div className="text-center">
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  Please verify your email address using the Google sign-in below.
                  This is required to claim your payment securely.
                </p>
              </div>
            </div>
          )}

          {step === "details" && (
            <div className="space-y-6">
              {emailVerified && (
                <div className="p-3 bg-green-50 dark:bg-green-900/20 rounded-md flex items-center space-x-3">
                  <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                  <div>
                    <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Email verified</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">{email}</p>
                  </div>
                </div>
              )}

              <div className="h-px bg-gray-200 dark:bg-gray-700 my-4"></div>

              {/* <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-sm font-bold text-gray-500 dark:text-gray-400">Email Claim Secret</label>
                  <input
                    type="text"
                    placeholder="Enter email claimsecret"
                    value={escrowSecret}
                    onChange={(e) => setEscrowSecret(e.target.value)}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-gray-500 dark:text-gray-400">Sender Address</label>
                  <input
                    type="text"
                    placeholder="Enter sender address"
                    value={senderAddress}
                    onChange={(e) => setSenderAddress(e.target.value)}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-bold text-gray-500 dark:text-gray-400">Partial Address</label>
                  <input
                    type="text"
                    placeholder="Enter partial address"
                    value={partialAddress}
                    onChange={(e) => setPartialAddress(e.target.value)}
                    disabled={loading}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono text-sm"
                  />
                </div>
              </div> */}
              {/* </div> */}
            </div>
          )}

          {step === "success" && (
            <div className="space-y-6">
              <div className="flex justify-center">
                <div className="w-16 h-16 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center">
                  <CheckCircle className="h-8 w-8 text-green-500 dark:text-green-400" />
                </div>
              </div>

              <h3 className="text-center font-medium text-lg text-gray-800 dark:text-gray-200">
                Payment Claimed Successfully
              </h3>
              
              <p className="text-center text-sm text-gray-600 dark:text-gray-400">
                Your payment has been successfully claimed to your wallet. The transaction has been recorded on the blockchain.
              </p>

              <div className="bg-green-50 dark:bg-green-900/20 rounded-lg p-4 border border-green-200 dark:border-green-800">
                <h4 className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-3 flex items-center">
                  <CheckCircle className="h-4 w-4 mr-2 text-green-500 dark:text-green-400" />
                  Transaction Details
                </h4>
                
                <div className="space-y-3">
                  {email && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-600 dark:text-gray-400">Email:</span>
                      <span className="font-medium text-gray-800 dark:text-gray-200">{email}</span>
                    </div>
                  )}
                  
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-gray-600 dark:text-gray-400">Transaction ID:</span>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 p-2 rounded border border-gray-300 dark:border-gray-600 overflow-x-auto">
                        <p className="font-mono text-xs truncate text-gray-800 dark:text-gray-200 max-w-[200px]">{txId}</p>
                      </div>
                      <button
                        onClick={() => copyToClipboard(txId, setCopiedTxId)}
                        className="ml-2 p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedTxId ? (
                          <CheckCircle className="h-4 w-4 text-green-500 dark:text-green-400" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-6 border-t border-gray-200 dark:border-gray-700">
          {step === "verify" && (
            <div className="w-full flex flex-col items-center justify-center">
              {nonceLoading ? (
                <div className="flex items-center justify-center py-3">
                  <Loader2 className="h-5 w-5 animate-spin text-gray-500 dark:text-gray-400" />
                </div>
              ) : nonce ? (
                <div style={{ width: '100%', display: 'flex', justifyContent: 'center' }}>
                  <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleError}
                        useOneTap={true}
                        use_fedcm_for_prompt={false} 
                        nonce={nonce}
                        type="standard"
                        shape="pill"
                        theme="filled_black"
                        size="large"
                        width="50%"
                      />
                </div>
              ) : (
                <div className="flex items-center justify-center py-3">
                  <span>Unable to initialize verification</span>
                </div>
              )}
            </div>
          )}

          {step === "details" && (
            <div className="space-y-4">
              {fromPaylink && (
                <div className="bg-purple-50 dark:bg-blue-900/30 rounded-lg p-4 border border-purple-200 dark:border-blue-800 mb-4">
                  <h3 className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-2 flex items-center">
                    <Mail className="h-4 w-4 mr-2 text-purple-500 dark:text-blue-400" />
                    Payment Link Details
                  </h3>
                  
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between items-center">
                      <span className="text-gray-600 dark:text-gray-400">Escrow Secret:</span>
                      <div className="flex items-center">
                        <span className="font-mono text-gray-800 dark:text-gray-200 mr-2 truncate max-w-[150px]">
                          {escrowSecret.substring(0, 12)}...
                        </span>
                        <button
                          onClick={() => copyToClipboard(escrowSecret, setCopied)}
                          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                        >
                          {copied ? <CheckCircle className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                    
                    <div className="flex justify-between items-center">
                      <span className="text-gray-600 dark:text-gray-400">Sender Address:</span>
                      <div className="flex items-center">
                        <span className="font-mono text-gray-800 dark:text-gray-200 mr-2 truncate max-w-[150px]">
                          {senderAddress.substring(0, 10)}...
                        </span>
                        <button
                          onClick={() => copyToClipboard(senderAddress, setCopiedAddress)}
                          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                        >
                          {copiedAddress ? <CheckCircle className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                    
                    <div className="flex justify-between items-center">
                      <span className="text-gray-600 dark:text-gray-400">Partial Address:</span>
                      <div className="flex items-center">
                        <span className="font-mono text-gray-800 dark:text-gray-200 mr-2 truncate max-w-[150px]">
                          {partialAddress.substring(0, 10)}...
                        </span>
                        <button
                          onClick={() => copyToClipboard(partialAddress, setCopiedPartialAddress)}
                          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                        >
                          {copiedPartialAddress ? <CheckCircle className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              
              <button
                onClick={handleClaim}
                disabled={loading || !escrowSecret || !senderAddress || !partialAddress}
                className={cn(
                  "w-full px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !escrowSecret || !senderAddress || !partialAddress
                    ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900",
                )}
              >
                {loading ? (
                  <div className="flex items-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Claiming Payment...
                  </div>
                ) : (
                  <div className="flex items-center">
                    <ArrowDownToLine className="mr-2 h-4 w-4" />
                    Claim Payment
                  </div>
                )}
              </button>
              <button
                onClick={() => setStep("verify")}
                disabled={loading}
                className="w-full px-4 py-2 text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 focus:outline-none transition-colors"
              >
                Back
              </button>
            </div>
          )}

          {step === "success" && (
            <button
              onClick={reset}
              className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-md text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors"
            >
              Claim Another Payment
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
