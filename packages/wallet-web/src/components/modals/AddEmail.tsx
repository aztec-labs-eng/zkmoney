import { useState, useEffect } from "react"
import { Loader2, Mail, Info } from "lucide-react"
import { CredentialResponse, GoogleLogin } from "@react-oauth/google"
import { PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { EmailStorage, TransactionService, AccountStorage } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail } from "src/hooks"
import { getPaymentOptions } from "src/utils"

interface AddEmailProps {
  opened: boolean
  onClose: () => void
  currentEmail?: string | null
  selectedAddress?: string
}

const EMAIL_LENGTH = 64

export function AddEmail({ opened, onClose, currentEmail, selectedAddress }: AddEmailProps) {
  const { kernelAccount } = useAccountContext()
  const { emailRegistryService } = useEmail()
  const { pxe } = useNetworkContext()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailAdded, setEmailAdded] = useState(false)
  const [nonce, setNonce] = useState("")

  const isChangingEmail = !!currentEmail

  useEffect(() => {
    const getNonce = async () => {
      if (!pxe) return
      const blockNumber = await pxe.getBlockNumber()
      setNonce(blockNumber.toString())
    }
    getNonce()
  }, [pxe])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (emailAdded) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [emailAdded])

  const handleClose = () => {
    setError(null)
    setEmailAdded(false)
    onClose()
  }

  const handleGoogleSuccess = async (credentialResponse: CredentialResponse) => {
    if (!emailRegistryService || !kernelAccount || !pxe) {
      setError("Email registry not initialized")
      return
    }

    if (!credentialResponse.credential) {
      setError("No credential received from Google")
      return
    }

    setLoading(true)
    setError(null)
    try {
      console.log("credentialResponse", credentialResponse)
      const publicKeyRegistry = new PublicKeyRegistry()
      const {
        input,
        subHash,
        emailHash: preEmailHash,
      } = await prepareJwtFromGoogle(credentialResponse.credential, publicKeyRegistry)
      console.log("input", input)

      // Create transaction queue item - estimated 30s for full process
      const queueService = TransactionQueueService.getInstance()
      const actionType = isChangingEmail ? "Change Email" : "Register Email"
      const queueId = queueService.addToQueue(`${actionType} in Registry`, 30000)
      queueService.updateStatus(queueId, "signing", 10)

      let result
      const paymentOptions = await getPaymentOptions(pxe)
      
      // Update status to simulating
      queueService.updateStatus(queueId, "simulating", 30)
      
      try {
        if (isChangingEmail && currentEmail) {
          result = await emailRegistryService.changeEmail(
            kernelAccount,
            currentEmail,
            input,
            preEmailHash,
            subHash,
            paymentOptions,
          )
        } else {
          result = await emailRegistryService.registerEmail(
            kernelAccount,
            input,
            preEmailHash,
            subHash,
            paymentOptions,
          )
        }
        
        // Update status to completed
        queueService.updateStatus(queueId, "success", 100, undefined, result.txHash.toString())
        
        // Create transaction record
        const emailAction = isChangingEmail ? "Change Email" : "Register Email"
        TransactionService.createEmailRegistryTransaction(
          queueId,
          result.txHash.toString(),
          emailAction,
          result.email
        )
        
        // Get current time for successful completion
        const completionTime = Date.now();
        
        // Update transaction timestamp and endTime in account storage
        const currentAccount = AccountStorage.getCurrentAccount()
        if (currentAccount) {
          const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === queueId);
          if (txIndex >= 0) {
            currentAccount.transactions[txIndex].timestamp = completionTime;
            currentAccount.transactions[txIndex].endTime = completionTime;
            currentAccount.transactions[txIndex].status = "success";
            currentAccount.transactions[txIndex].queueId = undefined; // Remove queueId to mark as no longer active
            AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
          }
        }
        
        EmailStorage.saveEmailToCache(kernelAccount.getAddress().toString(), result.email)

        if (!result) {
          throw new Error(isChangingEmail ? "Email change failed" : "Email registration failed")
        }

        console.log(
          isChangingEmail
            ? "Email change transaction completed"
            : "Email registration transaction completed",
        )
        setEmailAdded(true)
      } catch (err) {
        // Update status to failed
        queueService.updateStatus(
          queueId, 
          "failed", 
          100, 
          err instanceof Error ? err.message : "Unknown error"
        )
        
        throw err;  // Re-throw to be caught by outer catch
      }
    } catch (err) {
      console.error(isChangingEmail ? "Failed to change email:" : "Failed to add email:", err)
      setError(
        isChangingEmail
          ? "Failed to change email. Please try again."
          : "Failed to add email. Please try again.",
      )
    } finally {
      setLoading(false)
    }
  }

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  // const handleAppleSuccess = async (response: any) => {
  //   if (!emailRegistry || !kernelAccount || !pxe) {
  //     setError("Email registry not initialized")
  //     return
  //   }

  //   setLoading(true)
  //   setError(null)
  //   try {
  //     // TODO: Implement Apple-specific JWT handling
  //     // For now, show an error message
  //     setError("Apple Sign-in integration is coming soon!")
  //   } catch (err) {
  //     console.error(isChangingEmail ? "Failed to change email:" : "Failed to add email:", err)
  //     setError(isChangingEmail ? "Failed to change email. Please try again." : "Failed to add email. Please try again.")
  //   } finally {
  //     setLoading(false)
  //   }
  // }

  // const handleAppleError = () => {
  //   setError("Apple login failed. Please try again.")
  // }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
            {emailAdded
              ? "Email Updated"
              : isChangingEmail
              ? "Change Email"
              : "Add Email to Registry"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {emailAdded ? (
          <div className="flex flex-col items-center space-y-4 text-center">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              {isChangingEmail ? "Email Successfully Changed" : "Email Successfully Added"}
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {isChangingEmail
                ? "Your email has been successfully updated!"
                : "Your email has been successfully added to your account!"}
            </p>
            <button
              onClick={handleClose}
              className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
            >
              Got it
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center space-y-4 text-center">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              {isChangingEmail ? "Change Email in Registry" : "Add Email to Registry"}
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {isChangingEmail
                ? "Update your email using Google login. Your old email will be replaced with the new one."
                : "Add your email to your Aztec account using Google login. This will allow others to find and send assets to you using your email address."}
            </p>
            <div className="flex items-center space-x-2">
              <div className="relative group">
                <Info className="h-4 w-4 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-400 cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 shadow-lg">
                  <div className="text-left space-y-1">
                    <p>By {isChangingEmail ? "changing" : "adding"} your email:</p>
                    <ul className="list-disc pl-4">
                      <li>You'll need to verify via Google Sign-in</li>
                      <li>Your email will be hashed before storage</li>
                      {isChangingEmail && <li>Your old email will be removed</li>}
                    </ul>
                  </div>
                  <div className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-full w-2 h-2 border-8 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
                </div>
              </div>
            </div>
            {error && (
              <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                {error}
              </div>
            )}
            <div className="mt-6">
              {loading ? (
                <div className="flex items-center justify-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {isChangingEmail ? "Changing Email..." : "Adding Email..."}
                </div>
              ) : (
                <div className="space-y-4">
                  <GoogleLogin
                    onSuccess={handleGoogleSuccess}
                    onError={handleGoogleError}
                    useOneTap
                    nonce={nonce}
                  />
                  {/* <AppleSignin
                    authOptions={{
                      clientId: import.meta.env.VITE_APPLE_CLIENT_ID,
                      scope: 'email',
                      redirectURI: import.meta.env.VITE_APPLE_REDIRECT_URI,
                      state: nonce,
                      usePopup: true
                    }}
                    onSuccess={handleAppleSuccess}
                    onError={handleAppleError}
                    uiType="dark"
                    buttonExtraChildren="Continue with Apple"
                  /> */}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
