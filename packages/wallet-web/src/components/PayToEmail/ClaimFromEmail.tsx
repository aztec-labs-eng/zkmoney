import { useState, useEffect, useRef } from "react"
import { Mail, ArrowDownToLine, Loader2, Copy, CheckCheck, Info, AlertCircle, CheckCircle } from "lucide-react"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { AccountEscrowContract, getSponsoredFeePaymentMethod, stringToFixedByteArray, bytesToFields, EMAIL_LEN, prepareJwtFromGoogle, PublicKeyRegistry, JwtInput, SponsoredFeePaymentMethod, decodeJwt } from "@obsidion/kernel"
import { AztecAddress, Fr, Wallet, BatchCall, deriveKeys, UniqueNote } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { CredentialResponse, GoogleLogin, useGoogleLogin } from "@react-oauth/google"
import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress } from "@aztec/stdlib/keys"
import { useEmail } from "src/hooks"
import { useLocation, useNavigate } from "react-router-dom"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService } from "src/backend/services"
import { AccountStorage } from "src/backend"
import { Transaction } from "src/types"
import { NotesFilter } from "@aztec/stdlib/note"
import axios from "axios"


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
  const [jwt, setJwt] = useState<JwtInput | null>(null)
  const [partialAddress, setPartialAddress] = useState("")
  const { emailRegistryService } = useEmail()
  const [showNotification, setShowNotification] = useState(false)
  const [fromPaylink, setFromPaylink] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)
  const [isGoogleReady, setIsGoogleReady] = useState(true)
  
  // Component is always considered 'opened' when rendered
  const componentVisible = true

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
    console.log("secretParam", secretParam)
    console.log("senderParam", senderParam)
    console.log("partialAddressParam", partialAddressParam)
    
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
    
    // Check for stored parameters that might have been saved before Google auth redirect
    checkForStoredParams()
  }, [location, navigate])

  // Check URL for Google OAuth redirect code
  useEffect(() => {
    if (componentVisible) {
      const urlParams = new URLSearchParams(window.location.search)
      const code = urlParams.get('code')
      console.log("window.location.origin", window.location.origin)
      console.log("window.location.pathname", window.location.pathname)
      console.log("window.location.search", window.location.search)
      console.log("window",  window.location.origin + window.location.pathname)
      
      if (code) {
        // Clear the URL without refreshing the page
        window.history.replaceState({}, document.title, window.location.pathname)
        
        // Process the code
        processGoogleAuthCode(code)
        console.log("[ClaimFromEmail] Processed Google auth code:", code)
        console.log("[ClaimFromEmail] kernelAccount status:", kernelAccount ? "initialized" : "not initialized")
        
        // Check for stored payment parameters after authentication
        checkForStoredParams()
      }
    }
  }, [componentVisible])

  // Store payment parameters before Google authentication
  const storePaymentParams = () => {
    // Get the current parameters
    const searchParams = new URLSearchParams(location.search)
    const hashParams = location.hash ? new URLSearchParams(location.hash.split('?')[1] || '') : new URLSearchParams()
    
    // Check for and store payment parameters
    const secret = searchParams.get('secret') || hashParams.get('secret') || escrowSecret
    const sender = searchParams.get('sender') || hashParams.get('sender') || senderAddress
    const partial = searchParams.get('partial') || hashParams.get('partial') || partialAddress
    
    if (secret && sender && partial) {
      localStorage.setItem('claim_payment_params', JSON.stringify({
        secret,
        sender,
        partial
      }))
      console.log("[ClaimFromEmail] Stored payment parameters in localStorage")
    }
  }

  // Check for stored payment parameters after authentication
  const checkForStoredParams = () => {
    const storedParams = localStorage.getItem('claim_payment_params')
    if (storedParams) {
      try {
        const { secret, sender, partial } = JSON.parse(storedParams)
        console.log("[ClaimFromEmail] Retrieved stored payment parameters:", { secret, sender, partial })
        setEscrowSecret(secret)
        setSenderAddress(sender)
        setPartialAddress(partial)
        setFromPaylink(true)
        
        // Don't remove the stored params yet - they'll be cleared after successful claim
      } catch (e) {
        console.error("[ClaimFromEmail] Failed to parse stored payment parameters", e)
        localStorage.removeItem('claim_payment_params')
      }
    }
  }

  const processGoogleAuthCode = async (code: string) => {
    console.log("[ClaimFromEmail] Processing Google auth code:", code)
    // Comment out these checks to allow processing even if kernelAccount isn't initialized yet
    // if (!kernelAccount) {
    //   setError("Kernel account not initialized")
    //   return
    // }
    // if (!pxe) {
    //   setError("PXE not initialized")
    //   return
    // }
    // if (!emailRegistryService) {
    //   setError("Email registry not initialized")
    //   return
    // }

    setLoading(true)
    setError(null)
    
    try {
      // Exchange the code for tokens through our backend
      console.log("Exchanging code for tokens")
      const response = await axios.post(`${import.meta.env.VITE_BACKEND_URL}/api/auth/google/token`, { 
        code, 
        redirect_uri: window.location.origin + "/email_payments?tab=claim" 
      })
      const { tokens } = response.data
      console.log("tokens", tokens.id_token)

      if (!tokens || !tokens.id_token) {
        throw new Error("Failed to get valid tokens from Google")
      }

      //decode the id_token
      const decoded = decodeJwt(tokens.id_token)
      console.log("decoded", decoded)
      
      // Process the JWT token
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash } = await prepareJwtFromGoogle(
        tokens.id_token,
        publicKeyRegistry,
      )

      // Extract email from the decoded token
      if (decoded.payload && decoded.payload.email) {
        setEmail(decoded.payload.email)
      }

      // Set the JWT input for later use in claiming
      setJwt(input)
      
      // Set email as verified and move to the details step
      setEmailVerified(true)
      setStep("details")
      console.log("step", step)
    } catch (err) {
      console.error("[ClaimFromEmail] Failed to process Google login:", err)
      setError("Failed to process Google login. Please try again.")
    } finally {
      console.log("loading false")
      setLoading(false)
    }
  }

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

  // Use redirect flow instead of popup
  const googleLogin = useGoogleLogin({
    flow: "auth-code",
    ux_mode: "redirect",
    redirect_uri: window.location.origin + "/email_payments?tab=claim",
    onNonOAuthError: (error) => {
      console.error("Google login non-OAuth error:", error)
      setError("Google login failed. Please try again.")
    }
  })

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  // Modified helper function to also store payment parameters before Google login
  const handleGoogleLoginClick = () => {
    // Store payment parameters before redirect
    storePaymentParams()
    
    // Set flag in localStorage to remember we're in claim flow
    localStorage.setItem('email_payments_intent', 'claim');
    
    // Start Google login process
    googleLogin();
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

          // Clear stored payment parameters after successful claim
          localStorage.removeItem('claim_payment_params')
          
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
      
      // Clear stored payment parameters after successful claim
      localStorage.removeItem('claim_payment_params')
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


  const reset = () => {
    setStep("verify")
    setEmail("")
    setEmailVerified(false)
    setEscrowSecret("")
    setSenderAddress("")
    setPartialAddress("")
    setTxId("")
    setError(null)
    // Clear stored payment parameters when resetting
    localStorage.removeItem('claim_payment_params')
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

        <div className="p-6 border-t border-gray-200 dark:border-gray-700">
          {step === "verify" && (
            <div className="w-full flex flex-col items-center justify-center">
              {isGoogleReady ? (
                <div className="flex justify-center">
                  <button
                    onClick={() => handleGoogleLoginClick()}
                    className="flex items-center justify-center gap-2 px-4 py-2 bg-white text-gray-800 rounded-full border border-gray-300 hover:bg-gray-50 font-medium transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18">
                      <path
                        fill="#4285F4"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      />
                    </svg>
                    Sign in with Google
                  </button>
                </div>
              ) : (
                <div className="w-full flex justify-center py-3 bg-gray-100 dark:bg-gray-700 rounded-lg">
                  <Loader2 className="w-6 h-6 animate-spin text-purple-600 dark:text-blue-400" />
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

