import { useState, useEffect } from "react"
import { Mail, ArrowDownToLine, Loader2, Copy, CheckCircle, AlertCircle } from "lucide-react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import cn from "classnames"
import { JwtInput, PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { CredentialResponse, GoogleLogin } from "@react-oauth/google"
import { useEmail, usePayToEmail, useServiceStatus } from "src/hooks"
import { useLocation, useNavigate } from "react-router-dom"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TokenService, TokenStorage, TransactionService } from "src/backend/services"
import { getPaymentOptions } from "src/utils"
import { PayToEmailClaimTransactionResult } from "@obsidion/kernel"
import { useAccountModal } from "src/contexts/useAccountModalContext"
import { AztecAddress } from "@aztec/aztec.js"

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
  const { kernelAccount, accountExists } = useAccountContext()
  const { pxe, aztecNode } = useNetworkContext()
  const { showAccountCreateModal } = useAccountModal()
  const [receivedAmount, setReceivedAmount] = useState<string | null>(null)
  const [tokenSymbol, setTokenSymbol] = useState<string | null>(null)
  const [copiedTxId, setCopiedTxId] = useState(false)
  const [txId, setTxId] = useState<string | null>(null)
  const [nonce, setNonce] = useState<string | null>(null)
  const [nonceLoading, setNonceLoading] = useState(true)
  const [jwt, setJwt] = useState<JwtInput | null>(null)
  const [partialAddress, setPartialAddress] = useState("")
  const [tokenAddress, setTokenAddress] = useState<string | null>(null)
  const { emailRegistryService } = useEmail()
  const { payToEmailService } = usePayToEmail()
  const [nonceRetries, setNonceRetries] = useState(0)
  const [fromPaylink, setFromPaylink] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [copiedPartialAddress, setCopiedPartialAddress] = useState(false)
  const [queueId, setQueueId] = useState<string | null>(null)
  const [linkSuccess, setLinkSuccess] = useState(false)

  // Connect to service status if queueId exists
  useServiceStatus(payToEmailService, queueId);

  // Check if account exists and prompt to create one if needed
  useEffect(() => {
    if (accountExists === false) {
      // User doesn't have an account - show a message but don't automatically show modal
      // We'll trigger the modal when they try to proceed
      showAccountCreateModal()
      setError("You need to create an account to claim payments.")
    } else if (error === "You need to create an account to claim payments." && accountExists === true) {
      // Clear the error if they've created an account
      setError(null)
    }
  }, [accountExists])

  // Parse URL parameters on component mount
  useEffect(() => {
    // Get query parameters from both standard URL and hash-based routing
    const searchParams = new URLSearchParams(location.search)

    // Try to get params from either source
    const secretParam = searchParams.get('secret') 
    const senderParam = searchParams.get('sender') 
    const partialAddressParam = searchParams.get('partial') 
    const tokenAddressParam = searchParams.get('token')

    
    if (secretParam && senderParam && partialAddressParam && tokenAddressParam) {
      setEscrowSecret(secretParam)
      setSenderAddress(senderParam)
      setPartialAddress(partialAddressParam)
      setTokenAddress(tokenAddressParam)
      setFromPaylink(true)
      
      // We've pre-filled the parameters but still need email verification
      // Don't auto-set emailVerified or step
      
      // Clean the URL without reloading the page
      navigate(location.pathname, { replace: true })
    }
  }, [location, navigate])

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

  const handleClaimLinkInput = async (input: string) => {
    if (!input || input.trim() === '') return;
    
    try {
      let secret, sender, partial, tokenAddress;
      
      // If the input is a full URL, extract parameters
      if (input.includes('?')) {
        const url = new URL(input);
        secret = url.searchParams.get('secret');
        sender = url.searchParams.get('sender');
        partial = url.searchParams.get('partial');
        tokenAddress = url.searchParams.get('token');
      } else {
        // If it's just the parameters, try to parse them directly
        const params = new URLSearchParams(input);
        secret = params.get('secret');
        sender = params.get('sender');
        partial = params.get('partial');
        tokenAddress = params.get('token');
      }
      
      if (secret && sender && partial) {
        setEscrowSecret(secret);
        setSenderAddress(sender);
        setPartialAddress(partial);
        setTokenAddress(tokenAddress);
        setFromPaylink(true);
        setError(null); // Clear any existing errors
        
        // Show success message
        setLinkSuccess(true);
        
        // Clear success message after 3 seconds
        setTimeout(() => {
          setLinkSuccess(false);
        }, 3000);
        
        // If email is already verified, move to details step
        if (emailVerified) {
          setStep("details");
        }
        // Otherwise remain on verify step to allow Google sign-in
      } else {
        setError("Invalid claim link. Please check the link and try again.");
      }
    } catch (err) {
      setError("Invalid claim link format. Please check the link and try again.");
    }
  }

  const handleGoogleSuccess = async (credentialResponse: CredentialResponse) => {
    // Check if user has an account first
    if (accountExists === false) {
      setError("You need to create an account before claiming payments.")
      showAccountCreateModal()
      return
    }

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
      setEmailVerified(true);
      
      // Move to details if claim link parameters are already provided
      if (fromPaylink) {
        setStep("details");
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

  const handleClaim = async () => {
    // Check if user has an account first
    if (accountExists === false) {
      setError("You need to create an account before claiming payments.")
      showAccountCreateModal()
      return
    }
    if (!aztecNode) {
      setError("Aztec node not found")
      return
    }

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

    if (!tokenAddress) {
      setError("Please enter the token address")
      return
    }

    if (!emailRegistryService || !payToEmailService || !kernelAccount || !pxe || !jwt) {
      setError("Service not initialized or missing email verification")
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()
      
      // Create claim transaction queue item
      const claimQueueId = queueService.addToQueue(`Claim Payment using paylink`, 300000)
      setQueueId(claimQueueId)
      
      // Get fee payment options
      const paymentOptions = await getPaymentOptions(pxe)
    
      // Get email registry contract address
      const emailRegistry = await emailRegistryService.getEmailRegistry()
      
      // Call the claim method via service
      const result : PayToEmailClaimTransactionResult = await payToEmailService.claimPayment(
        escrowSecret,
        senderAddress,
        partialAddress,
        tokenAddress,
        jwt,
        emailRegistry.address,
        kernelAccount,
        paymentOptions
      )
      const txHash = (await result.txHash).toString()
      
      // Record transaction in history with minimal token information
      TransactionService.createEmailPaymentTransaction(
        claimQueueId,
        txHash,
        "Claim With Email",
        null,
        ""
      )

      // mark as being mined
      queueService.updateStatus(claimQueueId, "mining", 80, undefined, txHash)

      // fetch token information
      const tokenService = new TokenService(pxe, aztecNode, kernelAccount)
      const tokenInfo = await tokenService.fetchTokenInformation(tokenAddress, kernelAccount)
      TokenStorage.addToken({ address: tokenAddress, name: tokenInfo.name, symbol: tokenInfo.symbol, decimals: tokenInfo.decimals })

      const txResult = await result.txPromise

      // Update status to completed
      queueService.updateStatus(claimQueueId, "success", 100, undefined, txResult.txHash)
      
      // Update transaction with completion information
      TransactionService.updateTransactionCompletion(claimQueueId, "success", Date.now())
      
      // Set success data for display
      setTxId(txResult.txHash)
      setStep("success")
      setSuccess(true)
      
    } catch (err: any) {
      console.error("Failed to claim payment:", err)
      
      // Get transaction queue service to update status
      const queueService = TransactionQueueService.getInstance()
      if (queueId) {
        queueService.updateStatus(
          queueId,
          "failed",
          100,
          err instanceof Error ? err.message : "Unknown error"
        )
      }
      
      // Format error message more user-friendly
      let errorMessage = err instanceof Error ? err.message : 'Unknown error';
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
  }

  return (
    <div className="w-full max-w-md mx-auto">
      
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
              {accountExists === false && (
                <div className="mt-2">
                  <button 
                    onClick={showAccountCreateModal}
                    className="px-3 py-1 bg-red-700 hover:bg-red-800 dark:bg-red-700 dark:hover:bg-red-800 text-white rounded-md text-sm"
                  >
                    Create Account
                  </button>
                </div>
              )}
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
                  Please verify your email address using the Google sign-in pop-up.
                  This is required to claim your payment securely.
                </p>
              </div>

              {/* Consolidated status notifications */}
              {(emailVerified || fromPaylink) && (
                <div className="bg-green-50 dark:bg-green-900/20 rounded-md p-3">
                  <div className="space-y-3">
                    {emailVerified && (
                      <div className="flex items-center space-x-3">
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                        <div>
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Email verified</p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">{email}</p>
                        </div>
                      </div>
                    )}
                    
                    {fromPaylink && (
                      <div className="flex items-center space-x-3">
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                        <div>
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Claim link Read!</p>
                        </div>
                      </div>
                    )}
                    
                    {linkSuccess && !fromPaylink && !error && (
                      <div className="flex items-center space-x-3">
                        <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                        <div>
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Processing claim link</p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">Please wait...</p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
              
            {!escrowSecret && !partialAddress && !senderAddress && ( 
              <div className="space-y-2">
                <label className="text-sm font-bold text-gray-500 dark:text-gray-400">Or paste claim link here or in the url</label>
                <input
                  type="text"
                  placeholder="Paste claim link"
                  onChange={(e) => handleClaimLinkInput(e.target.value)}
                  className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono text-sm"
                />
              </div>
            )}
            </div>
          )}

          {step === "details" && (
            <div className="space-y-6">
              {/* Consolidated status notifications */}
              <div className="bg-green-50 dark:bg-green-900/20 rounded-md p-3">
                <div className="space-y-3">
                  {emailVerified && (
                    <div className="flex items-center space-x-3">
                      <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      <div>
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Email verified</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{email}</p>
                      </div>
                    </div>
                  )}
                  
                  {fromPaylink && (
                    <div className="flex items-center space-x-3">
                      <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      <div>
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Claim link success</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Ready to claim payment</p>
                      </div>
                    </div>
                  )}
                  
                  {linkSuccess && !fromPaylink && !error && (
                    <div className="flex items-center space-x-3">
                      <CheckCircle className="h-5 w-5 text-green-500 dark:text-green-400" />
                      <div>
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">Processing claim link</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">Please wait...</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="h-px bg-gray-200 dark:bg-gray-700 my-4"></div>

              {/* Claim link input in details step */}
              {!fromPaylink && (
                <div className="space-y-2 mb-4">
                  <label className="text-sm font-bold text-gray-500 dark:text-gray-400">Paste claim link</label>
                  <input
                    type="text"
                    placeholder="Paste your claim link here"
                    onChange={(e) => handleClaimLinkInput(e.target.value)}
                    className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:focus:ring-blue-500 dark:focus:border-blue-500 font-mono text-sm"
                  />
                </div>
              )}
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
                Your payment has been successfully claimed to your wallet.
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
                <div className="w-full">
                  {/* Hidden container for OneTap flow */}
                  <div id="google-one-tap-container" className="hidden">
                    <GoogleLogin
                      onSuccess={handleGoogleSuccess}
                      onError={handleGoogleError}
                      useOneTap={true}
                      nonce={nonce}
                      type="icon"
                      context="signin"
                      auto_select={true}
                    />
                  </div>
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
              
              <button
                onClick={handleClaim}
                disabled={loading || !escrowSecret || !senderAddress || !partialAddress || !payToEmailService || !emailRegistryService || !jwt}
                className={cn(
                  "w-full px-4 py-3 flex items-center justify-center rounded-md transition-colors",
                  loading || !escrowSecret || !senderAddress || !partialAddress || !payToEmailService || !emailRegistryService || !jwt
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
