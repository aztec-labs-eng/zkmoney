import { useState, useEffect } from "react"
import { Loader2, Mail, Info, X } from "lucide-react"
import { CredentialResponse, GoogleLogin } from "@react-oauth/google"
import { PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { EmailStorage, TransactionService } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail } from "src/hooks"
import { useServiceStatus } from "src/hooks"
import { getPaymentOptions } from "src/utils"
import { EmailTransactionResult } from "@obsidion/kernel"

interface AddEmailProps {
  opened: boolean
  onClose: () => void
  currentEmail?: string | null
  selectedAddress?: string
}

const EMAIL_LENGTH = 64

export function AddEmail({ opened, onClose, currentEmail }: AddEmailProps) {
  const { kernelAccount } = useAccountContext()
  const { emailRegistryService } = useEmail()
  const { pxe } = useNetworkContext()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailAdded, setEmailAdded] = useState(false)
  const [nonce, setNonce] = useState("")
  const [queueId, setQueueId] = useState<string | null>(null)

  useServiceStatus(emailRegistryService, queueId)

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
        email,
      } = await prepareJwtFromGoogle(credentialResponse.credential, publicKeyRegistry)
      console.log("input", input)

      // Create transaction queue item - estimated 30s for full process
      const queueService = TransactionQueueService.getInstance()
      const actionType = isChangingEmail ? "Change Email" : "Register Email"
      const newQueueId = queueService.addToQueue(`${actionType} in Registry`, 240000)
      setQueueId(newQueueId)

      // Queue is now updated via the useServiceStatus hook events

      let result: EmailTransactionResult
      const paymentOptions = await getPaymentOptions(pxe)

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

        // Create transaction record
        const txHash = (await result.txHash).toString()
        const emailAction = isChangingEmail ? "Change Email" : "Register Email"
        console.log("email", email)
        TransactionService.createEmailRegistryTransaction(newQueueId, txHash, emailAction, email)
        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)
        const txResult = await result.txPromise

        // Update status to completed - this is still required to finalize the transaction
        queueService.updateStatus(newQueueId, "success", 100, undefined, txResult.txHash)

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

        EmailStorage.saveEmailToCache(kernelAccount.getAddress().toString(), txResult.email)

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
          newQueueId,
          "failed",
          100,
          err instanceof Error ? err.message : "Unknown error",
        )

        throw err // Re-throw to be caught by outer catch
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm transition-opacity duration-300"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        className="w-full max-w-[500px] rounded-xl bg-white dark:bg-gray-800 p-8 text-gray-900 dark:text-white shadow-2xl transition-all duration-300 ease-in-out transform"
        style={{
          boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)",
        }}
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100">
            {emailAdded
              ? "Email Updated"
              : isChangingEmail
              ? "Change Email"
              : "Add Email to Registry"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1 transition-colors duration-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {emailAdded ? (
          <div className="flex flex-col items-center space-y-5 text-center py-6">
            <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-full">
              <Mail className="h-12 w-12 text-green-600 dark:text-green-400" />
            </div>
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-100">
              {isChangingEmail ? "Email Successfully Changed" : "Email Successfully Added"}
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              {isChangingEmail
                ? "Your email has been successfully updated in the registry."
                : "Your email has been successfully added to the registry and linked with your account."}
            </p>
            <button
              onClick={handleClose}
              className="mt-8 px-5 py-2.5 font-medium bg-purple-600 dark:bg-blue-600 text-white rounded-lg hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-800 transition-colors duration-200 shadow-md hover:shadow-lg"
            >
              Got it
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center space-y-5 text-center">
            <div className="p-3 bg-purple-100 dark:bg-blue-900/30 rounded-full">
              <Mail className="h-10 w-10 text-purple-600 dark:text-blue-400" />
            </div>
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-100">
              {isChangingEmail ? "Change Email in Registry" : "Add Email to Registry"}
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              {isChangingEmail
                ? "Update your email using Google Sign-In. Your old email will be replaced with the new one."
                : "Link your Google account to your Aztec account using the popup at the top right of the screen. This will allow others to find and send assets directly to you using your email address."}
            </p>

            <div className="flex items-center mt-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg w-full max-w-md">
              <Info className="h-5 w-5 mr-3 flex-shrink-0 text-blue-500 dark:text-blue-400" />
              <span className="text-sm text-blue-700 dark:text-blue-300 text-left">
                Your email will be securely hashed before storage.
              </span>
            </div>

            {error && (
              <div className="mt-4 rounded-lg bg-red-100 dark:bg-red-900/30 p-4 text-red-700 dark:text-red-200 w-full max-w-md border border-red-200 dark:border-red-800">
                {error}
              </div>
            )}

            <div className="mt-6 w-full">
              {loading ? (
                <div className="flex items-center justify-center p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                  <Loader2 className="mr-3 h-5 w-5 animate-spin text-purple-600 dark:text-blue-400" />
                  <span className="font-medium">
                    {isChangingEmail ? "Changing Email..." : "Adding Email..."}
                  </span>
                </div>
              ) : (
                <div className="space-y-4" style={{ display: "none" }}>
                  <GoogleLogin
                    onSuccess={handleGoogleSuccess}
                    onError={handleGoogleError}
                    useOneTap={true}
                    nonce={nonce}
                  />
                </div>
              )}

              {/*!loading && (
                <button
                  onClick={() => {
                    const googleLoginButton = document.querySelector(
                      '[aria-labelledby="button-label"]',
                    )
                    if (googleLoginButton) {
                      ;(googleLoginButton as HTMLElement).click()
                    }
                  }}
                  className="w-full mt-4 flex items-center justify-center px-5 py-3 bg-white text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:bg-gray-700 dark:text-gray-200 dark:border-gray-600 dark:hover:bg-gray-600 transition-colors duration-200 shadow-sm"
                >
                  <svg className="w-5 h-5 mr-3" viewBox="0 0 24 24">
                    <path
                      fill="currentColor"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    />
                    <path
                      fill="currentColor"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="currentColor"
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                    />
                    <path
                      fill="currentColor"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    />
                    <path fill="none" d="M1 1h22v22H1z" />
                  </svg>
                  Continue with Google
                </button>
              )*/}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
