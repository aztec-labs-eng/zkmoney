import { useState, useEffect } from "react"
import { Mail, ArrowDownToLine, Loader2, Copy, CheckCheck, Info, AlertCircle } from "lucide-react"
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
    
    console.log("[ClaimFromEmail] URL parameters check:", { 
      secret: secretParam ? "present" : "missing", 
      sender: senderParam ? "present" : "missing", 
      partial: partialAddressParam ? "present" : "missing"
    })
    
    if (secretParam && senderParam && partialAddressParam) {
      setEscrowSecret(secretParam)
      setSenderAddress(senderParam)
      setPartialAddress(partialAddressParam)
      setFromPaylink(true)
      
      // Clean the URL without reloading the page
      navigate(location.pathname, { replace: true })
      
      console.log("[ClaimFromEmail] Auto-filled escrow details from URL parameters")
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
        console.log("[ClaimFromEmail] Setting nonce value:", nonceValue)
        setNonce(nonceValue)
      } catch (err) {
        console.error("[ClaimFromEmail] Error getting nonce:", err)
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
      console.log("[ClaimFromEmail] Processing Google credential")
      console.log("[ClaimFromEmail] Using nonce value:", nonce)
      const publicKeyRegistry = new PublicKeyRegistry()
      
      // Process the JWT from Google
      const {
        input,
        subHash,
        emailHash: preEmailHash,
      } = await prepareJwtFromGoogle(credentialResponse.credential, publicKeyRegistry)
      console.log("input", input)
      setJwt(input)
      
      // Extract email from the credential response
      try {
        const decodedToken = JSON.parse(atob(credentialResponse.credential.split('.')[1]));
        if (decodedToken.email) {
          setEmail(decodedToken.email);
          console.log("[ClaimFromEmail] Verified email:", decodedToken.email);
        }
      } catch (parseErr) {
        console.error("[ClaimFromEmail] Could not extract email from token:", parseErr);
      }
      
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
      const claimQueueId = queueService.addToQueue(`Claim Payment from Email Escrow`, 30000)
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
          console.log("[ClaimFromEmail] Registering account with secret and partial address")
          await pxe.registerAccount(secret, paddy)
          
          console.log("[ClaimFromEmail] Registering sender address:", sender.toString())
          await pxe.registerSender(sender)
        } catch (registrationError) {
          console.error("[ClaimFromEmail] Error registering account or sender:", registrationError)
          throw new Error("Failed to register account or sender. Please check your credentials and try again.")
        }

        const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
        const escrowAddress = await computeAddress(escrowPublicKeys, paddy)

        console.log("[ClaimFromEmail] Using escrow address:", escrowAddress.toString())
        
        // Skip note retrieval - we'll proceed directly with the claim
        // Just use default token info since we can't retrieve from notes
        let tokenInfo = {
          symbol: "TOKEN",
          name: "Unknown Token",
          address: "0x0",
          logo: "",
          amount: 0,
          decimals: 18,
          price: 0
        };
        
        const escrowInstance = await AccountEscrowContract.at(escrowAddress, kernelAccount as Wallet)

        // Update status to simulating
        queueService.updateStatus(claimQueueId, "simulating", 60)
        
        try {
          // Prepare the claim transaction
          const claimTx = escrowInstance.methods.claim(jwt as any, registryAddress)
          
          // Simulate the transaction first
          await claimTx.simulate()
          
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
            {
              symbol: "Asset",
              name: "Email Payment",
              address: "0x0",
              logo: "",
              amount: 0,
              decimals: 18,
              price: 0
            },
            ""
          )
          
          // Update transaction timestamp and endTime in account storage
          const currentAccount = AccountStorage.getCurrentAccount()
          if (currentAccount) {
            const txIndex = currentAccount.transactions.findIndex((tx: Transaction) => tx.queueId === claimQueueId);
            if (txIndex >= 0) {
              currentAccount.transactions[txIndex].timestamp = completionTime;
              currentAccount.transactions[txIndex].endTime = completionTime;
              currentAccount.transactions[txIndex].status = "success";
              currentAccount.transactions[txIndex].queueId = undefined; // Remove queueId to mark as no longer active
              AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
            }
          }
          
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
          if (errorMessage.includes("unable to be added to state")) {
            errorMessage = "Transaction simulation failed. This could be because the funds have already been claimed or there's an issue with the escrow contract.";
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
      setError("Please enter the escrow secret")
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
      
      // Show success notification popup
      setShowNotification(true)
    } catch (err) {
      console.error("Failed to claim payment:", err)
      setError(`Failed to claim payment: ${err instanceof Error ? err.message : 'Unknown error'}`)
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

  return (
    <div className="relative">
      {/* Success Notification Popup */}
      {showNotification && (
        <div className="fixed inset-0 flex items-center justify-center z-50 pointer-events-none">
          <div className="bg-white dark:bg-gray-800 py-4 px-6 rounded-lg shadow-lg border border-green-500 dark:border-green-600 max-w-md transform transition-all pointer-events-auto animate-scaleIn">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="flex-shrink-0">
                  <CheckCheck className="h-6 w-6 text-green-500" />
                </div>
                <div>
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">
                    Payment Claimed Successfully!
                  </h3>
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                    Your payment has been claimed and added to your wallet.
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setShowNotification(false)}
                className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none"
              >
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}

      <div>
        {success ? (
          <div className="flex flex-col items-center space-y-4 text-center p-6">
            <ArrowDownToLine className="h-12 w-12 text-green-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Payment Claimed Successfully
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              You have successfully claimed the payment sent to your email!
            </p>
            
            <div className="w-full bg-gray-50 dark:bg-gray-800 rounded-lg p-4 mt-4 text-left">
              <h4 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2">
                Transaction Details
              </h4>
              
              <div className="space-y-4">
                {txId && (
                  <div className="flex flex-col space-y-1">
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Transaction ID:
                    </label>
                    <div className="flex items-center">
                      <div className="bg-white dark:bg-gray-700 px-3 py-2 rounded border border-gray-300 dark:border-gray-600 flex-1 font-mono text-sm overflow-x-auto">
                        {txId}
                      </div>
                      <button 
                        onClick={() => copyToClipboard(txId, setCopiedTxId)}
                        className="ml-2 p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                      >
                        {copiedTxId ? <CheckCheck className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
            
            <button
              onClick={() => {
                setSuccess(false)
                setEscrowSecret("")
                setEmail("")
                setSenderAddress("")
                setReceivedAmount(null)
                setTokenSymbol(null)
                setTxId(null)
              }}
              className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
            >
              Claim Another Payment
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex items-center justify-center">
              <ArrowDownToLine className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            </div>
            <h2 className="text-xl font-bold text-center text-gray-800 dark:text-gray-200">
              Claim Email Payment
            </h2>
            <p className="text-center text-gray-600 dark:text-gray-400">
              Verify your email and enter the escrow secret to claim your payment
            </p>

            {error && (
              <div className="rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                {error}
              </div>
            )}

            <div className="space-y-4">
              {/* Email Verification Section */}
              <div className="p-4 border border-gray-200 dark:border-gray-700 rounded-lg">
                <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2 flex items-center">
                  Step 1: Verify Your Email
                  {jwt && <CheckCheck className="ml-2 h-5 w-5 text-green-500" />}
                </h3>
                
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                    Sign in with the same email address the funds were sent to.
                  </p>
                  
                  <div className="flex items-center justify-center">
                    {loading ? (
                      <div className="flex items-center">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        <span>Verifying Email...</span>
                      </div>
                    ) : jwt ? (
                      <div className="flex flex-col items-center space-y-2">
                        <div className="flex items-center text-green-600 dark:text-green-400">
                          <CheckCheck className="mr-2 h-5 w-5" />
                          <span>Email successfully verified</span>
                        </div>
                        {email && (
                          <div className="text-sm text-gray-600 dark:text-gray-400 font-medium mt-1">
                            {email}
                          </div>
                        )}
                      </div>
                    ) : nonceLoading ? (
                      <div className="flex items-center">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        <span>Preparing verification...</span>
                      </div>
                    ) : nonce ? (
                      <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleError}
                        useOneTap
                        nonce={nonce}
                      />
                    ) : (
                      <div className="flex flex-col items-center space-y-2">
                        <div className="text-red-500 dark:text-red-400 mb-2">
                          Unable to initialize Google login.
                        </div>
                        <button
                          onClick={handleRetryNonce}
                          className="px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500"
                        >
                          Retry
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              
              {/* Escrow Information Section */}
              <div className="p-4 border border-gray-200 dark:border-gray-700 rounded-lg">
                <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2 flex items-center">
                  Step 2: Enter Escrow Details
                  {fromPaylink && escrowSecret && senderAddress && partialAddress && (
                    <CheckCheck className="ml-2 h-5 w-5 text-green-500" />
                  )}
                </h3>
                
                {fromPaylink ? (
                  <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-md mb-4">
                    <div className="flex items-center text-green-600 dark:text-green-400 mb-2">
                      <CheckCheck className="mr-2 h-5 w-5" />
                      <span className="font-medium">Payment details pre-filled from link</span>
                    </div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      All required payment details have been automatically filled from the payment link.
                      Simply verify your email and click "Claim Payment" to receive your funds.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                        Escrow Secret
                      </label>
                      <input
                        type="text"
                        value={escrowSecret}
                        onChange={(e) => setEscrowSecret(e.target.value)}
                        placeholder="Enter the escrow secret"
                        disabled={loading}
                        className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono"
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        The escrow secret should have been shared with you by the sender
                      </p>
                    </div>

                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                        Sender Address
                      </label>
                      <input
                        type="text"
                        value={senderAddress}
                        onChange={(e) => setSenderAddress(e.target.value)}
                        placeholder="Enter the sender address"
                        disabled={loading}
                        className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono"
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        The sender address should have been shared with you by the sender
                      </p>
                    </div>

                    <div className="flex flex-col gap-2">
                      <label className="text-sm font-bold text-gray-500 dark:text-gray-400">
                        Partial Address
                      </label>
                      <input
                        type="text"
                        value={partialAddress}
                        onChange={(e) => setPartialAddress(e.target.value)}
                        placeholder="Enter the partial address"
                        disabled={loading}
                        className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono"
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        The partial address should have been shared with you by the sender
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={handleClaim}
                disabled={loading || !escrowSecret || !senderAddress || !partialAddress || !jwt}
                className={cn(
                  "w-full mt-6 px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !escrowSecret || !senderAddress || !partialAddress || !jwt
                    ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900"
                )}
              >
                {loading ? (
                  <div className="flex items-center">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Claiming...
                  </div>
                ) : (
                  <div className="flex items-center">
                    <ArrowDownToLine className="mr-2 h-4 w-4" />
                    Claim Payment
                  </div>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
} 